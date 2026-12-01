import { brevoConfigSchema } from '@pg/shared';
import { ConnectorHttpError, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext } from './types.js';

/**
 * Brevo API v3 — READ ONLY (header `api-key`). Docs: developers.brevo.com (contacts, lists, rate limits 10 req/s on /contacts).
 * - Simulator follow-up list membership → signal « simulateur terminé » + inbound lead exclusion (30 d)
 *   + hard block « séquence simulateur en cours » for the duration of the Brevo automation (ADR 0008).
 * - emailBlacklisted contacts → `optout` (additive: an opt-out is never removed by a sync).
 * Automation email opens/clicks are NOT exposed by the public API (docs/SOURCES.md, À VÉRIFIER).
 */

const BASE = 'https://api.brevo.com/v3';
const DAY = 86_400_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface BrevoContact {
  id: number;
  email?: string;
  emailBlacklisted?: boolean;
  createdAt?: string;
  modifiedAt?: string;
  listIds?: number[];
  attributes?: Record<string, unknown>;
}

const auth = (ctx: ConnectorContext) => {
  if (!ctx.secrets.apiKey) throw new Error('Clé API Brevo manquante.');
  return { 'api-key': ctx.secrets.apiKey };
};

const label = (c: BrevoContact): string | null => {
  const a = c.attributes ?? {};
  const pick = (...keys: string[]) => keys.map((k) => a[k]).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  return pick('OFFICINE', 'PHARMACIE', 'SOCIETE', 'COMPANY', 'ENTREPRISE') ?? ([pick('PRENOM', 'FIRSTNAME'), pick('NOM', 'LASTNAME')].filter(Boolean).join(' ') || null);
};

export const brevoAdapter: ConnectorAdapter = {
  key: 'brevo',
  async health(ctx) {
    try {
      const account = await readJson<{ companyName?: string; plan?: Array<{ type: string }> }>(`${BASE}/account`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      const lists = await readJson<{ lists: Array<{ id: number; name: string; uniqueSubscribers?: number }> }>(`${BASE}/contacts/lists?limit=50&sort=desc`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      return {
        ok: true,
        message: `Connecté${account.companyName ? ` à ${account.companyName}` : ''} : ${lists.lists.length} listes.`,
        discovered: { lists: lists.lists.map((l) => ({ id: l.id, name: l.name, size: l.uniqueSubscribers ?? null })) },
      };
    } catch (e) {
      return { ok: false, message: brevoAuthHint(e, ctx.secrets.apiKey) };
    }
  },
  async run(ctx) {
    const cfg = brevoConfigSchema.parse(ctx.config);
    const out = emptyOutput();
    const now = Date.now();

    // 1. Simulator follow-up lists → inbound signal + 30-day exclusion from outbound.
    for (const listId of cfg.simulatorListIds) {
      let offset = 0;
      for (;;) {
        const page = await readJson<{ contacts: BrevoContact[]; count: number }>(`${BASE}/contacts/lists/${listId}/contacts?limit=500&offset=${offset}`, { headers: auth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal });
        for (const c of page.contacts) {
          out.read += 1;
          if (!c.email) continue;
          const email = c.email.toLowerCase();
          const at = c.createdAt ?? c.modifiedAt ?? new Date(now).toISOString();
          out.signals.push({
            typeKey: 'simulator_completed',
            occurredAt: at,
            email,
            label: label(c),
            evidence: { excerpt: `Simulateur complété, contact dans la liste Brevo n°${listId} (séquence de relance)` },
            // Same key as the Webflow submission of the same day → one signal, two sources.
            dedupKey: `simulator:${email}:${at.slice(0, 10)}`,
          });
          const ageDays = (now - new Date(at).getTime()) / DAY;
          // Same externalRef as the Webflow submission of the same day → one sequence entry, whichever source sees it first.
          if (ageDays < cfg.sequenceDays) {
            out.suppressions.push({ listKey: 'sequence_simulateur', email, reason: 'Séquence de relance simulateur (Brevo) en cours : aucun email ni séquence', externalRef: `simulator-sequence:${email}:${at.slice(0, 10)}`, ttlDays: cfg.sequenceDays - ageDays });
          }
          if (ageDays < cfg.inboundExclusionDays) {
            out.suppressions.push({ listKey: 'inbound_actif', email, reason: 'Lead inbound (simulateur) : traité par les commerciaux, pas par lemlist', externalRef: `brevo:${c.id}:inbound`, ttlDays: Math.ceil(cfg.inboundExclusionDays - ageDays) });
          }
        }
        offset += page.contacts.length;
        if (page.contacts.length === 0 || offset >= page.count) break;
        await pause(150);
      }
    }

    // 2. Opt-outs (incremental by modifiedSince).
    const since = typeof ctx.cursor?.modifiedSince === 'string' ? ctx.cursor.modifiedSince : null;
    let offset = 0;
    let maxModified = since;
    for (;;) {
      const q = new URLSearchParams({ limit: '1000', offset: String(offset) });
      if (since) q.set('modifiedSince', since);
      const page = await readJson<{ contacts: BrevoContact[]; count: number }>(`${BASE}/contacts?${q.toString()}`, { headers: auth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal });
      for (const c of page.contacts) {
        out.read += 1;
        if (c.modifiedAt && (!maxModified || c.modifiedAt > maxModified)) maxModified = c.modifiedAt;
        if (c.emailBlacklisted && c.email) {
          out.suppressions.push({ listKey: 'optout', email: c.email.toLowerCase(), reason: 'Désinscrit dans Brevo', externalRef: `brevo:${c.id}:optout` });
        }
      }
      offset += page.contacts.length;
      if (page.contacts.length === 0 || offset >= page.count) break;
      await pause(120);
    }
    out.notes.push(`${out.signals.length} leads simulateur, ${out.suppressions.filter((s) => s.listKey === 'optout').length} désinscrits.`);
    out.notes.push('Ouvertures/clics des emails d’automation : non exposés par l’API publique Brevo.');
    return { ...out, nextCursor: maxModified ? { modifiedSince: maxModified } : (ctx.cursor ?? null) };
  },
};

/**
 * Turns a Brevo refusal into an actionable French message. The two usual causes of a 401 with a key that « works »:
 * Brevo's « Adresses IP autorisées » protection (new IPs are blocked until approved in Brevo), and an SMTP key
 * (`xsmtpsib-…`) pasted instead of an API key (`xkeysib-…`). Brevo's own reason is kept; the key is never echoed.
 */
export function brevoAuthHint(e: unknown, key: string | undefined): string {
  if (!(e instanceof ConnectorHttpError) || (e.status !== 401 && e.status !== 403)) return (e as Error).message;
  const k = (key ?? '').trim();
  const reason = /—\s*(.*)$/.exec(e.message)?.[1] ?? '';
  const brevoSays = (() => {
    try {
      return (JSON.parse(reason) as { message?: string }).message ?? reason;
    } catch {
      return reason;
    }
  })();
  if (k.startsWith('xsmtpsib-'))
    return 'C’est une clé SMTP (xsmtpsib-…), pas une clé API. Dans Brevo : Paramètres → SMTP & API → onglet « Clés API » → « Générer une nouvelle clé API » (elle commence par xkeysib-).';
  if (/ip/i.test(brevoSays))
    return `Brevo bloque l’adresse IP du serveur (« ${brevoSays} »). Dans Brevo : Paramètres → Sécurité → Adresses IP autorisées, autorisez l’IP indiquée (ou désactivez le blocage), puis retestez.`;
  if (k && !k.startsWith('xkeysib-'))
    return `Clé refusée (${e.status}) : une clé API Brevo commence par « xkeysib- ». Vérifiez que vous avez copié la clé API (Paramètres → SMTP & API → Clés API).${brevoSays ? ` Brevo : « ${brevoSays} »` : ''}`;
  return `Clé API refusée (${e.status})${brevoSays ? ` — Brevo : « ${brevoSays} »` : ''}. Causes fréquentes : adresse IP non autorisée (Paramètres → Sécurité → Adresses IP autorisées) ou clé désactivée.`;
}
