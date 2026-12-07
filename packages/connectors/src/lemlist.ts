import { lemlistConfigSchema } from '@pg/shared';
import { ConnectorHttpError, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext, type KnownEmail } from './types.js';

/**
 * lemlist API — READ side (docs/SOURCES.md §lemlist, developer.lemlist.com).
 * Auth: HTTP Basic with an EMPTY login and the API key as password. Rate limit 20 req / 2 s → ~5 req/s here.
 * - GET /api/campaigns?version=v2                              campaigns (for the Envois screen)
 * - GET /api/v2/campaigns/{id}/export/leads?state=all&format=json  leads + state → « en séquence »
 * - GET /api/v2/unsubscribes/variables?offset&limit            unsubscribed emails → optout
 */

export const LEMLIST_BASE = 'https://api.lemlist.com/api';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const lemlistAuth = (apiKey: string) => ({ authorization: `Basic ${Buffer.from(`:${apiKey}`).toString('base64')}` });

export interface LemlistCampaign {
  id: string;
  name: string;
  status: string;
}

const key = (ctx: ConnectorContext) => {
  if (!ctx.secrets.apiKey) throw new Error('Clé API lemlist manquante.');
  return ctx.secrets.apiKey;
};

export async function listLemlistCampaigns(apiKey: string, fetchImpl?: typeof fetch): Promise<LemlistCampaign[]> {
  const res = await readJson<unknown>(`${LEMLIST_BASE}/campaigns?version=v2&limit=100`, { headers: lemlistAuth(apiKey), fetchImpl, retries: 2 });
  const arr = Array.isArray(res) ? res : ((res as { campaigns?: unknown[] }).campaigns ?? []);
  return (arr as Array<Record<string, unknown>>).map((c) => ({ id: String(c._id ?? c.id), name: String(c.name ?? ''), status: String(c.status ?? '') }));
}

export const lemlistAdapter: ConnectorAdapter = {
  key: 'lemlist',
  async health(ctx) {
    try {
      const campaigns = await listLemlistCampaigns(key(ctx), ctx.fetch);
      const running = campaigns.filter((c) => c.status === 'running').length;
      return { ok: true, message: `Connecté : ${campaigns.length} campagnes, dont ${running} en cours.`, discovered: { campaigns } };
    } catch (e) {
      const msg = e instanceof ConnectorHttpError && e.status === 401 ? 'Clé API refusée (401).' : (e as Error).message;
      return { ok: false, message: msg };
    }
  },
  async run(ctx) {
    const cfg = lemlistConfigSchema.parse(ctx.config);
    const out = emptyOutput();
    const headers = lemlistAuth(key(ctx));

    // 1. Leads, campaign by campaign. lemlist only gives the LAST event of each lead (`state`), not a status:
    //    - running / paused campaign → « en séquence » (owned list: a lead whose campaign ends leaves it),
    //      unless the lead bounced or unsubscribed;
    //    - any campaign → « pas intéressé » (6 months) and « email invalide ».
    // Leads carry a FINESS custom field on this account: it is passed along so matching does not rely on the email.
    if (cfg.syncSequences) {
      const lower = (a: string[]) => new Set(a.map((x) => x.toLowerCase()));
      const notInSeq = lower(cfg.notInSequenceStates);
      const notInterested = lower(cfg.notInterestedStates);
      const bounced = lower(cfg.bouncedStates);
      const delivered = lower(cfg.deliveredStates);
      const deliveredEmails = new Set<string>();
      const all = (await listLemlistCampaigns(key(ctx), ctx.fetch)).filter((c) => !['draft', 'archived'].includes(c.status));
      let inSeq = 0, notInt = 0, bounce = 0;
      const known = new Map<string, KnownEmail>();
      for (const c of all) {
        const live = ['running', 'paused'].includes(c.status);
        const res = await readJson<unknown>(`${LEMLIST_BASE}/v2/campaigns/${encodeURIComponent(c.id)}/export/leads?state=all&format=json`, { headers, fetchImpl: ctx.fetch, signal: ctx.signal });
        const leads = (Array.isArray(res) ? res : ((res as { leads?: unknown[] }).leads ?? [])) as Array<Record<string, unknown>>;
        for (const l of leads) {
          out.read += 1;
          const email = typeof l.email === 'string' && l.email.includes('@') ? l.email.trim().toLowerCase() : null;
          const rawFiness = String(l.FINESS ?? l.finess ?? '').replace(/\s/g, '').toUpperCase();
          const finess = /^[0-9AB]{9}$/.test(rawFiness) ? rawFiness : null;
          const state = String(l.state ?? l.status ?? '').toLowerCase();
          if (!email && !finess) continue;
          if (email && finess) {
            const id = typeof l._id === 'string' ? l._id : null;
            known.set(email, { email, finess, firstName: typeof l.firstName === 'string' ? l.firstName : null, lastName: typeof l.lastName === 'string' ? l.lastName : null, lemlistLeadId: id });
          }
          if (live && !notInSeq.has(state) && email) {
            inSeq += 1;
            out.suppressions.push({ listKey: 'en_sequence', email, finess, reason: `En séquence lemlist : « ${c.name} »`, externalRef: `lemlist:${c.id}:${email}` });
          }
          if (notInterested.has(state)) {
            notInt += 1;
            out.suppressions.push({ listKey: 'pas_interesse', email, finess, reason: `Pas intéressé (lemlist, « ${c.name} »)`, externalRef: `lemlist:notint:${c.id}:${email ?? finess}`, ttlDays: 180 });
          }
          if (delivered.has(state) && email) deliveredEmails.add(email);
          if (bounced.has(state) && email) {
            bounce += 1;
            out.suppressions.push({ listKey: 'bounce', email, reason: `Email en échec (lemlist, « ${c.name} »)`, externalRef: `lemlist:bounce:${email}` });
          }
        }
        await pause(250);
      }
      out.ownedLists.push('en_sequence');
      out.knownEmails = [...known.values()];
      out.deliveredEmails = [...deliveredEmails];
      out.notes.push(`${all.length} campagne(s) lue(s) : ${known.size} email(s) avec FINESS, ${inSeq} lead(s) en séquence, ${notInt} « pas intéressé », ${bounce} email(s) en échec.`);
    }

    // 2. Unsubscribed emails → optout (additive, never removed by a sync).
    let offset = 0;
    let unsub = 0;
    for (;;) {
      const res = await readJson<unknown>(`${LEMLIST_BASE}/v2/unsubscribes/variables?offset=${offset}&limit=100`, { headers, fetchImpl: ctx.fetch, signal: ctx.signal });
      const items = (Array.isArray(res) ? res : ((res as { data?: unknown[]; variables?: unknown[] }).data ?? (res as { variables?: unknown[] }).variables ?? [])) as Array<Record<string, unknown> | string>;
      for (const it of items) {
        out.read += 1;
        const v = typeof it === 'string' ? it : String(it.value ?? it.email ?? '');
        if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
          unsub += 1;
          out.suppressions.push({ listKey: 'optout', email: v.toLowerCase(), reason: 'Désinscrit dans lemlist', externalRef: `lemlist:unsub:${v.toLowerCase()}` });
        }
      }
      if (items.length < 100) break;
      offset += items.length;
      await pause(250);
    }
    out.notes.push(`${unsub} email(s) désinscrit(s).`);
    return out;
  },
};

// ─── Résultats growth (ADR 0018): per-campaign statistics over a period (READ ONLY) ─────────────────────────────
// Verified 2026-12-07 on developer.lemlist.com:
// - GET /api/campaigns?version=v2&limit=100&offset=…                   → [{ _id, name, status, createdAt }]
// - GET /api/v2/campaigns/{id}/stats?startDate=ISO&endDate=ISO         → { nbLeadsLaunched, nbLeadsReached, delivered,
//   opened, clicked, replied, nbLeadsInterested, meetingBooked, messagesBounced, nbLeadsUnsubscribed, … }

export interface LemlistCampaignStats {
  id: string;
  name: string;
  status: string;
  contacted: number;
  delivered: number;
  opened: number;
  clicked: number;
  replied: number;
  interested: number;
  meetingBooked: number;
  bounced: number;
  unsubscribed: number;
}

export async function lemlistCampaignStats(ctx: ConnectorContext, from: Date, to: Date): Promise<LemlistCampaignStats[]> {
  if (!ctx.secrets.apiKey) throw new Error('Clé API lemlist manquante.');
  const headers = lemlistAuth(ctx.secrets.apiKey);
  type Camp = { _id: string; name: string; status?: string; createdAt?: string };
  const campaigns: Camp[] = [];
  for (let offset = 0; ; offset += 100) {
    // v2 answers { campaigns: [...], pagination } (older answers: a bare array) — same parsing as listLemlistCampaigns.
    const res = await readJson<unknown>(`${LEMLIST_BASE}/campaigns?version=v2&limit=100&offset=${offset}`, { headers, fetchImpl: ctx.fetch, signal: ctx.signal });
    const page = (Array.isArray(res) ? res : ((res as { campaigns?: Camp[] }).campaigns ?? [])) as Camp[];
    campaigns.push(...page);
    if (page.length < 100) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  // Only campaigns that existed during the period and were ever launched.
  const relevant = campaigns.filter((c) => c.status !== 'draft' && (!c.createdAt || Date.parse(c.createdAt) < to.getTime()));
  const out: LemlistCampaignStats[] = [];
  for (const c of relevant) {
    type S = Record<string, unknown>;
    const s = await readJson<S>(
      `${LEMLIST_BASE}/v2/campaigns/${encodeURIComponent(c._id)}/stats?startDate=${encodeURIComponent(from.toISOString())}&endDate=${encodeURIComponent(new Date(to.getTime() - 1).toISOString())}`,
      { headers, fetchImpl: ctx.fetch, signal: ctx.signal },
    ).catch(() => null);
    await new Promise((r) => setTimeout(r, 120)); // 20 requests / 2 s per key
    if (!s) continue;
    const n = (k: string) => (typeof s[k] === 'number' ? (s[k] as number) : 0);
    const row = {
      id: c._id,
      name: c.name,
      status: c.status ?? '',
      contacted: n('nbLeadsLaunched') || n('nbLeadsReached'),
      delivered: n('delivered'),
      opened: n('opened'),
      clicked: n('clicked'),
      replied: n('replied'),
      interested: n('nbLeadsInterested'),
      meetingBooked: n('meetingBooked'),
      bounced: n('messagesBounced'),
      unsubscribed: n('nbLeadsUnsubscribed'),
    };
    if (row.contacted + row.delivered + row.replied + row.meetingBooked > 0) out.push(row);
  }
  return out.sort((a, b) => b.contacted - a.contacted);
}

/** Campaign name ↔ utm_campaign: lowercase, accents and punctuation folded to « _ ». */
export const campaignKey = (s: string | null | undefined) =>
  (s ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
