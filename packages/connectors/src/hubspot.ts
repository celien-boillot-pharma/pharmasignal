import { hubspotConfigSchema, suggestListForLifecycle, suggestListForStage, type HubspotConfig } from '@pg/shared';
import { ConnectorHttpError, normFiness, normSiret, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext, type GrowthMeetingFact, type SuppressionFact } from './types.js';

/**
 * HubSpot CRM v3 — READ ONLY (GET endpoints only, minimal read scopes).
 * Docs: developers.hubspot.com (CRM objects, pipelines, properties). Rate limit ≥ 100 req/10 s → ~8 req/s max here.
 */

const BASE = 'https://api.hubapi.com';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Page<T> {
  results: T[];
  paging?: { next?: { after: string } };
}
interface HsObject {
  id: string;
  properties: Record<string, string | null>;
  associations?: { companies?: { results: Array<{ id: string }> } };
}

const auth = (ctx: ConnectorContext) => {
  const token = ctx.secrets.token;
  if (!token) throw new Error('Jeton HubSpot manquant.');
  return { authorization: `Bearer ${token}` };
};

async function* paginate(path: string, ctx: ConnectorContext): AsyncGenerator<HsObject> {
  let after: string | undefined;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const page = await readJson<Page<HsObject>>(`${BASE}${path}${sep}limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`, {
      headers: auth(ctx),
      fetchImpl: ctx.fetch,
      signal: ctx.signal,
    });
    for (const r of page.results) yield r;
    after = page.paging?.next?.after;
    if (after) await pause(120);
  } while (after);
}

export async function discoverHubspot(ctx: ConnectorContext) {
  const headers = auth(ctx);
  const pipelines = await readJson<{ results: Array<{ id: string; label: string; stages: Array<{ id: string; label: string }> }> }>(`${BASE}/crm/v3/pipelines/deals`, { headers, fetchImpl: ctx.fetch });
  let lifecycle: Array<{ value: string; label: string }> = [];
  try {
    const prop = await readJson<{ options: Array<{ value: string; label: string }> }>(`${BASE}/crm/v3/properties/companies/lifecyclestage`, { headers, fetchImpl: ctx.fetch });
    lifecycle = prop.options.map((o) => ({ value: o.value, label: o.label }));
  } catch {
    /* crm.schemas.companies.read not granted: lifecycle mapping stays manual */
  }
  return { pipelines: pipelines.results, lifecycle };
}

/** Fills empty mappings with label-based suggestions (no portal-specific IDs in code). */
export function withDefaultMappings(cfg: HubspotConfig, discovered: Awaited<ReturnType<typeof discoverHubspot>>): HubspotConfig {
  const dealStages = cfg.dealStages.length
    ? cfg.dealStages
    : discovered.pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, label: s.label, pipeline: p.label, listKey: suggestListForStage(s.label) })));
  const lifecycle = cfg.lifecycle.length ? cfg.lifecycle : discovered.lifecycle.map((o) => ({ ...o, listKey: suggestListForLifecycle(o.value, o.label) }));
  return { ...cfg, dealStages, lifecycle };
}

/** Contact properties written by Pharmagreen's HubSpot workflows for growth meetings (verified 2026-12-07). */
export const GROWTH_PROPS = ['apporteur_rdv', 'segment_rdv', 'date_rdv_celien', 'canal_dacquisition', 'calendly_utm_source', 'calendly_utm_medium', 'calendly_utm_campaign', 'calendly_utm_content', 'calendly_utm_term', 'rdv_planifie_par', 'closedate'];

/**
 * HubSpot workflows store « Date RDV Célien » at midnight Europe/Paris (22:00 or 23:00 UTC the day before): such a
 * value is a calendar day, kept as that Paris day at 12:00 UTC so it never slips into the previous day or month.
 * A value with a real time of day is kept as is.
 */
export function parisDay(iso: string): string {
  const d = new Date(iso);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  const midnight = parts.hour === '00' && parts.minute === '00' && parts.second === '00' && d.getUTCMilliseconds() === 0;
  return midnight ? `${parts.year}-${parts.month}-${parts.day}T12:00:00.000Z` : d.toISOString();
}

/** Pure mapper: a HubSpot contact → growth meeting, or null when it is not one (no « Apporteur RDV » or no date). */
export function toGrowthMeeting(ct: { id: string; properties: Record<string, string | null | undefined> }, companyName: string | null): GrowthMeetingFact | null {
  const p = ct.properties;
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  const apporteur = clean(p.apporteur_rdv);
  const bookedAt = clean(p.date_rdv_celien);
  if (!apporteur || !bookedAt || Number.isNaN(Date.parse(bookedAt))) return null;
  const seg = clean(p.segment_rdv)?.toLowerCase();
  return {
    hubspotContactId: ct.id,
    email: clean(p.email)?.toLowerCase() ?? null,
    firstName: clean(p.firstname),
    lastName: clean(p.lastname),
    companyName: companyName ?? clean(p.company),
    hubspotCompanyId: clean(p.associatedcompanyid),
    apporteur: apporteur.toLowerCase(),
    segment: seg === 'pharmacie' || seg === 'association' ? seg : null,
    bookedAt: parisDay(bookedAt),
    canal: clean(p.canal_dacquisition),
    utmSource: clean(p.calendly_utm_source)?.toLowerCase() ?? null,
    utmMedium: clean(p.calendly_utm_medium)?.toLowerCase() ?? null,
    utmCampaign: clean(p.calendly_utm_campaign) ?? null,
    utmContent: clean(p.calendly_utm_content) ?? null,
    utmTerm: clean(p.calendly_utm_term) ?? null,
    plannedBy: clean(p.rdv_planifie_par),
    customerAt: clean(p.closedate) && !Number.isNaN(Date.parse(p.closedate!)) ? new Date(p.closedate!).toISOString() : null,
  };
}

export const hubspotAdapter: ConnectorAdapter = {
  key: 'hubspot',
  async health(ctx) {
    try {
      await readJson(`${BASE}/crm/v3/objects/companies?limit=1&properties=name`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      const discovered = await discoverHubspot(ctx);
      const stages = discovered.pipelines.reduce((n, p) => n + p.stages.length, 0);
      return { ok: true, message: `Connecté : ${discovered.pipelines.length} pipeline(s), ${stages} étapes, ${discovered.lifecycle.length} stades de cycle de vie.`, discovered };
    } catch (e) {
      const msg = e instanceof ConnectorHttpError && e.status === 401 ? 'Jeton refusé (401).' : e instanceof ConnectorHttpError && e.status === 403 ? 'Scope manquant (403) : vérifiez les scopes de lecture.' : (e as Error).message;
      return { ok: false, message: msg };
    }
  },
  async run(ctx) {
    const cfg = hubspotConfigSchema.parse(ctx.config);
    const out = emptyOutput();
    const lifecycleMap = new Map(cfg.lifecycle.filter((l) => l.listKey).map((l) => [l.value, l]));
    const stageMap = new Map(cfg.dealStages.filter((s) => s.listKey).map((s) => [s.id, s]));
    out.ownedLists = [...new Set([...lifecycleMap.values(), ...stageMap.values()].map((x) => x.listKey as string))];
    if (out.ownedLists.length === 0) out.notes.push('Aucun mapping configuré : rien n’est envoyé vers les blacklists.');

    const companies = new Map<string, { finess: string | null; siret: string | null; name: string | null }>();
    const props = ['name', 'lifecyclestage', cfg.finessProperty, cfg.siretProperty].map(encodeURIComponent).join(',');
    for await (const c of paginate(`/crm/v3/objects/companies?archived=false&properties=${props}`, ctx)) {
      out.read += 1;
      const finess = normFiness(c.properties[cfg.finessProperty]);
      const siret = normSiret(c.properties[cfg.siretProperty]);
      companies.set(c.id, { finess, siret, name: c.properties.name?.trim() || null });
      if (finess || siret) out.links.push({ finess, siret, hubspotCompanyId: c.id });
      const lc = c.properties.lifecyclestage;
      const m = lc ? lifecycleMap.get(lc) : undefined;
      if (m?.listKey) {
        out.suppressions.push({ listKey: m.listKey, finess, siret, hubspotCompanyId: c.id, reason: `HubSpot : cycle de vie « ${m.label} »`, externalRef: `company:${c.id}:lifecycle` });
      }
    }

    if (stageMap.size) {
      for await (const d of paginate('/crm/v3/objects/deals?archived=false&properties=dealstage,pipeline,dealname&associations=companies', ctx)) {
        out.read += 1;
        const st = stageMap.get(d.properties.dealstage ?? '');
        if (!st?.listKey) continue;
        for (const a of d.associations?.companies?.results ?? []) {
          const co = companies.get(a.id);
          const fact: SuppressionFact = {
            listKey: st.listKey,
            finess: co?.finess ?? null,
            siret: co?.siret ?? null,
            hubspotCompanyId: a.id,
            reason: `HubSpot : transaction « ${st.label} » (${st.pipeline})`,
            externalRef: `deal:${d.id}:${a.id}`,
          };
          out.suppressions.push(fact);
        }
      }
    }
    out.notes.push(`${companies.size} entreprises lues, ${out.links.length} avec FINESS ou SIRET, ${out.suppressions.length} faits de blacklist.`);

    // Contacts → known emails of each pharmacy (primary company), so that simulator submissions (email only) match.
    // Needs the read scope on contacts; without it the step is skipped with a clear note (nothing else changes).
    try {
      out.knownEmails = [];
      out.growthMeetings = [];
      for await (const ct of paginate(`/crm/v3/objects/contacts?archived=false&properties=email,firstname,lastname,associatedcompanyid,company,${GROWTH_PROPS.join(',')}`, ctx)) {
        out.read += 1;
        const email = ct.properties.email?.trim().toLowerCase();
        const companyId = ct.properties.associatedcompanyid;
        const g = toGrowthMeeting(ct, companies.get(companyId ?? '')?.name ?? null);
        if (g) out.growthMeetings.push(g);
        if (!email || !email.includes('@') || !companyId) continue;
        const co = companies.get(companyId);
        out.knownEmails.push({ email, hubspotCompanyId: companyId, finess: co?.finess ?? null, siret: co?.siret ?? null, firstName: ct.properties.firstname ?? null, lastName: ct.properties.lastname ?? null, hubspotContactId: ct.id });
      }
      out.notes.push(`${out.knownEmails.length} contacts HubSpot rattachés à une entreprise (emails connus), ${out.growthMeetings.length} RDV growth.`);
    } catch (e) {
      if (e instanceof ConnectorHttpError && e.status === 403) out.notes.push('Contacts non lus : ajoutez le droit « crm.objects.contacts.read » à la clé de service HubSpot pour rattacher les simulations par email.');
      else throw e;
    }
    return out;
  },
};
