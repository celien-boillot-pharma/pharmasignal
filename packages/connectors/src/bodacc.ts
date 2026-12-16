import { readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type OrgFact, type SignalFact, type SuppressionFact } from './types.js';

/**
 * BODACC (DILA) — public legal announcements, Opendatasoft API v2.1, anonymous (docs/SOURCES.md §BODACC, verified
 * 2026-11-25 and again on real data 2026-11-30). Licence Ouverte v2.0 — source: bodacc.fr / DILA.
 *
 * There is no NAF field: we read the pharmacy-related announcements (full text « pharmacie » / « officine ») of two
 * families, then the platform matches them to pharmacies by SIREN (`registre`, both seller and buyer are listed).
 * - `vente`      → signal « Cession de fonds (BODACC) » on every known pharmacy cited (hard trigger, new owner).
 * - `collective` → liquidation: blacklist « Procédure collective »; redressement / sauvegarde: negative signal
 *                  « Redressement judiciaire » + the same blacklist for a year. Claims lists, plans… are ignored.
 * - `modification` → legal form, capital or management changed: « Changement de structure » (ADR 0024).
 * - `dpc`        → « Dépôt des comptes »: the closing date of the financial year (`depot.dateCloture`) gives the
 *                  pharmacy's fiscal year end (MM-DD), which drives the « Clôture d'exercice dans 15 à 90 jours »
 *                  window signal (ADR 0023). Read through the Opendatasoft `exports/json` endpoint (no 10 000 offset
 *                  cap): 30 months on the first run, then incremental. The latest closing date per SIREN wins.
 * Only official, dated facts are stored. No person's name is copied (data minimisation): seller and buyer stay SIRENs.
 */

const DATASET = 'https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales';
const BASE = `${DATASET}/records`;
const EXPORT = `${DATASET}/exports/json`;
const DPC_BACKFILL_MONTHS = 30; // accounts are filed yearly, up to ~7 months after the closing: 2.5 years covers 2 filings
const PAGE = 100;
const MAX_OFFSET = 10_000;
const BACKFILL_DAYS = 90; // ownership change: half-life 60 d, hard trigger 45 d
const OVERLAP_DAYS = 7; // rectifications and late publications
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const frDate = (iso: string) => iso.split('-').reverse().join('/');

export interface BodaccRecord {
  id: string;
  dateparution: string;
  familleavis: string;
  typeavis?: string | null;
  registre?: string[] | null;
  cp?: string | null;
  ville?: string | null;
  commercant?: string | null;
  jugement?: string | null;
  listeetablissements?: string | null;
  modificationsgenerales?: string | null;
  url_complete?: string | null;
}

const parse = <T>(v: string | null | undefined): T | null => {
  if (!v) return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

/** SIRENs cited in the announcement (9 digits, without the spaced duplicates). */
export const sirensOf = (r: BodaccRecord): string[] => [...new Set((r.registre ?? []).map((x) => x.replace(/\s/g, '')).filter((x) => /^\d{9}$/.test(x)))];

/** « … au prix stipulé de 450000.00 euros » → « 450 000 € ». */
export function salePrice(r: BodaccRecord): string | null {
  const e = parse<{ etablissement?: { origineFonds?: string } | Array<{ origineFonds?: string }> }>(r.listeetablissements);
  const list = Array.isArray(e?.etablissement) ? e!.etablissement : e?.etablissement ? [e.etablissement] : [];
  for (const x of list) {
    const m = /prix[^0-9]{0,30}([0-9][0-9\s.,]*)\s*(?:euros|eur|€)/i.exec(x.origineFonds ?? '');
    if (m) {
      const n = Math.round(Number(m[1]!.replace(/\s/g, '').replace(/,(\d{1,2})$/, '.$1').replace(/,/g, '')));
      if (Number.isFinite(n) && n > 0) return `${n.toLocaleString('fr-FR').replace(/\u202f/g, ' ')} €`;
    }
  }
  return null;
}

/** What a « modification » announcement changes, when it matters for us (legal form, capital, management). */
export function companyChanges(r: BodaccRecord): string[] {
  const d = (parse<{ descriptif?: string }>(r.modificationsgenerales)?.descriptif ?? '').toLowerCase();
  const out: string[] = [];
  if (d.includes('forme juridique')) out.push('forme juridique');
  if (d.includes('capital')) out.push('capital');
  if (d.includes('administration')) out.push('gérance');
  return out;
}

export type CollectiveKind = 'liquidation' | 'redressement' | null;
/** Only the judgments that change the situation; claims lists, plan changes and other orders are ignored. */
export function collectiveKind(r: BodaccRecord): CollectiveKind {
  const n = (parse<{ nature?: string }>(r.jugement)?.nature ?? '').toLowerCase();
  if (n.includes('liquidation') && (n.includes('ouverture') || n.includes('conversion') || n.includes('clôture'))) return 'liquidation';
  if ((n.includes('redressement') && (n.includes('ouverture') || n.includes('prononçant'))) || n.includes("ouverture d'une procédure de sauvegarde")) return 'redressement';
  return null;
}

/** Pure mapper: one announcement → signals / blacklist facts, one per SIREN cited (matched later, by SIREN). */
export function mapBodaccRecord(r: BodaccRecord): { signals: SignalFact[]; suppressions: SuppressionFact[] } {
  const signals: SignalFact[] = [];
  const suppressions: SuppressionFact[] = [];
  if (r.typeavis && r.typeavis !== 'annonce') return { signals, suppressions }; // rectificatif / annulation
  const url = r.url_complete ?? undefined;
  const day = frDate(r.dateparution);
  for (const siren of sirensOf(r)) {
    if (r.familleavis === 'vente') {
      const price = salePrice(r);
      signals.push({
        typeKey: 'ownership_change_bodacc',
        occurredAt: `${r.dateparution}T00:00:00Z`,
        siret: siren,
        evidence: { excerpt: `Cession du fonds de commerce publiée au BODACC le ${day}${price ? ` (prix stipulé : ${price})` : ''}`, url, value: r.id },
        dedupKey: `bodacc:${r.id}:${siren}`,
        reviewIfUnmatched: false,
      });
    } else if (r.familleavis === 'modification') {
      const what = companyChanges(r);
      if (!what.length) continue;
      signals.push({
        typeKey: 'company_change',
        occurredAt: `${r.dateparution}T00:00:00Z`,
        siret: siren,
        evidence: { excerpt: `Modification publiée au BODACC le ${day} : ${what.join(', ')}`, url, value: r.id },
        dedupKey: `bodacc:${r.id}:${siren}`,
        reviewIfUnmatched: false,
      });
    } else if (r.familleavis === 'collective') {
      const kind = collectiveKind(r);
      if (!kind) continue;
      const nature = parse<{ nature?: string }>(r.jugement)?.nature ?? 'Procédure collective';
      suppressions.push({
        listKey: 'procedure_collective',
        siret: siren,
        reason: `${nature} (BODACC du ${day})`,
        externalRef: `bodacc:${r.id}:${siren}`,
        ttlDays: kind === 'redressement' ? 365 : null,
      });
      if (kind === 'redressement') {
        signals.push({
          typeKey: 'receivership',
          occurredAt: `${r.dateparution}T00:00:00Z`,
          siret: siren,
          evidence: { excerpt: `${nature} (BODACC du ${day})`, url, value: r.id },
          dedupKey: `bodacc:${r.id}:${siren}`,
          reviewIfUnmatched: false,
        });
      }
    }
  }
  return { signals, suppressions };
}

export interface DpcRecord {
  registre?: string[] | null;
  depot?: string | null;
  dateparution: string;
  typeavis?: string | null;
}

/** Accounts filings → one fact per SIREN with its latest closing date as MM-DD (fiscal year end). */
export function fiscalYearEnds(records: DpcRecord[]): OrgFact[] {
  const latest = new Map<string, string>();
  for (const r of records) {
    if (r.typeavis === 'annulation') continue;
    const closing = parse<{ dateCloture?: string }>(r.depot)?.dateCloture ?? '';
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(closing)) continue;
    for (const siren of sirensOf(r as BodaccRecord)) {
      const prev = latest.get(siren);
      if (!prev || closing > prev) latest.set(siren, closing);
    }
  }
  return [...latest].map(([siren, closing]) => ({ siret: siren, fiscalYearEnd: closing.slice(5), fiscalYearClosedOn: closing }));
}

export function dpcExportUrl(since: string): string {
  const u = new URL(EXPORT);
  u.searchParams.set('where', `familleavis='dpc' AND dateparution >= date'${since}' AND (search('pharmacie') OR search('officine'))`);
  u.searchParams.set('select', 'registre,depot,dateparution,typeavis');
  return u.toString();
}

export function bodaccUrl(since: string, offset: number): string {
  const u = new URL(BASE);
  u.searchParams.set('where', `(familleavis='vente' OR familleavis='collective' OR familleavis='modification') AND dateparution >= date'${since}' AND (search('pharmacie') OR search('officine'))`);
  u.searchParams.set('select', 'id,dateparution,familleavis,typeavis,registre,cp,ville,commercant,jugement,listeetablissements,modificationsgenerales,url_complete');
  u.searchParams.set('order_by', 'dateparution asc, id asc');
  u.searchParams.set('limit', String(PAGE));
  u.searchParams.set('offset', String(offset));
  return u.toString();
}

export const bodaccAdapter: ConnectorAdapter = {
  key: 'bodacc',
  async health(ctx) {
    const since = isoDay(new Date(Date.now() - 30 * 86_400_000));
    const r = await readJson<{ total_count: number }>(bodaccUrl(since, 0).replace(`limit=${PAGE}`, 'limit=1'), { fetchImpl: ctx.fetch, retries: 1 });
    return { ok: true, message: `BODACC accessible : ${r.total_count} annonce(s) de cession ou de procédure collective liées aux pharmacies sur 30 jours.`, discovered: { last30Days: r.total_count } };
  },
  async run(ctx) {
    const out = emptyOutput();
    const cursor = (ctx.cursor ?? null) as ({ lastDate?: string; dpcLastDate?: string } & Record<string, unknown>) | null;
    const since = cursor?.lastDate
      ? isoDay(new Date(new Date(`${cursor.lastDate}T00:00:00Z`).getTime() - OVERLAP_DAYS * 86_400_000))
      : isoDay(new Date(Date.now() - BACKFILL_DAYS * 86_400_000));
    let offset = 0;
    let last = cursor?.lastDate ?? null;
    let ventes = 0, procedures = 0, modifications = 0;
    for (;;) {
      const page = await readJson<{ total_count: number; results: BodaccRecord[] }>(bodaccUrl(since, offset), { fetchImpl: ctx.fetch, signal: ctx.signal });
      for (const r of page.results) {
        out.read += 1;
        if (!last || r.dateparution > last) last = r.dateparution;
        const m = mapBodaccRecord(r);
        out.signals.push(...m.signals);
        out.suppressions.push(...m.suppressions);
        if (r.familleavis === 'vente') ventes += 1;
        else if (r.familleavis === 'modification') modifications += m.signals.length ? 1 : 0;
        else if (m.suppressions.length) procedures += 1;
      }
      offset += page.results.length;
      if (page.results.length < PAGE || offset + PAGE > MAX_OFFSET) break;
      await pause(200);
    }
    out.notes.push(`${out.read} annonce(s) BODACC depuis le ${frDate(since)} : ${ventes} cession(s), ${procedures} procédure(s) collective(s), ${modifications} changement(s) de structure retenu(s). Rattachement par SIREN. Source : bodacc.fr / DILA (Licence Ouverte 2.0).`);

    // Accounts filings → fiscal year end (ADR 0023).
    const dpcSince = cursor?.dpcLastDate
      ? isoDay(new Date(new Date(`${cursor.dpcLastDate}T00:00:00Z`).getTime() - OVERLAP_DAYS * 86_400_000))
      : (() => {
          const d = new Date();
          d.setUTCMonth(d.getUTCMonth() - DPC_BACKFILL_MONTHS);
          return isoDay(d);
        })();
    const dpc = await readJson<DpcRecord[]>(dpcExportUrl(dpcSince), { fetchImpl: ctx.fetch, signal: ctx.signal, timeoutMs: 180_000 });
    let dpcLast = cursor?.dpcLastDate ?? null;
    for (const r of dpc) if (!dpcLast || r.dateparution > dpcLast) dpcLast = r.dateparution;
    out.orgFacts = fiscalYearEnds(dpc);
    out.read += dpc.length;
    out.notes.push(`${dpc.length} dépôt(s) de comptes depuis le ${frDate(dpcSince)} : date de clôture d’exercice connue pour ${out.orgFacts.length} SIREN.`);
    const next: Record<string, string> = {};
    if (last) next.lastDate = last;
    if (dpcLast) next.dpcLastDate = dpcLast;
    return { ...out, nextCursor: Object.keys(next).length ? next : (cursor ?? undefined) };
  },
};
