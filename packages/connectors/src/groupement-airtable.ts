import type { GroupementHealthMetrics } from '@pg/shared';
import { sirenOf, type AirtableRow } from './crosssell-airtable.js';

/**
 * Groupement health (ADR 0016) — READ ONLY from the live Airtable base (GET list-records via `readAirtableTable`,
 * fields requested by ID). IDs verified on 2026-11-30 on « Base prod (17 novembre 2025) ».
 */
export const GROUPEMENT_TABLES = {
  groupements: {
    id: 'tblE0cVEK5tJc703F',
    f: {
      name: 'fldbPfijZAgGGOeWx',
      comment: 'fldp2KgEVJlqDIiKu',
      adherents: 'fldzaQ1ZL7UL3K5Yb',
      remise: 'fld9OGAYLAnG1gTHO',
      contractDonations: 'fldn5I06rcVyID4or',
      contracts: 'fldwxD3RVzRDRqqIQ',
    },
  },
  contracts: {
    id: 'tble597FhIMaTDGNR',
    f: {
      label: 'fldVi4wNB6pUsq9b7',
      groupement: 'fldkm2ixXBHpW4xDH',
      rate: 'fldP8eH1WzVJH3gPT',
      type: 'fld3iRjo2aRUxm66N',
      start: 'fldSSz2w3BoEwvXpZ',
      end: 'fldJ6gPVeQgOVux36',
      autoRenewal: 'fldCIeuqfWkOl1wRx',
      renewed: 'fldODAtzVbeQZlalI',
    },
  },
  pharmacies: {
    id: 'tbl6dWnglWON0gBE5',
    f: {
      name: 'fld2uzsJDX54FsAd8',
      usageName: 'fldMrTS5JgWEmJBVI',
      city: 'fldJNlz5b8xg33cm0',
      siren: 'flddE1SmzwJFaZ9dT',
      statut: 'fldQuboPAExrCiALF',
      groupement: 'fldBJdvGBZV5gUYuJ',
      usageStatut: 'fldHYMCFuxEpeZB2T',
      phone: 'fld4zPug0Puj6UsY0',
      mobile: 'fld7mLGlsaOdWQKu3',
      firstName: 'fldGoXheSAOE0ctMa',
      lastName: 'fldajTu9jcX9MyGFU',
    },
  },
  dons: {
    id: 'tbldzb64ismAWOayA',
    f: {
      created: 'fldu1hrNJcfVgdXVU',
      date: 'fldLYxbsbn6ZzYOCK',
      siren: 'flddfpvyCc8Gx1xbJ',
      value: 'fldsGGR3bYZ1vGsR5',
      groupement: 'fld4CfQStzHAHDpHP',
    },
  },
} as const;

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.length ? str(v[0]) : null;
  if (typeof v === 'object' && 'name' in (v as object))
    return String((v as { name: unknown }).name).trim() || null;
  return null;
};
const num = (v: unknown): number | null => {
  const n =
    typeof v === 'number'
      ? v
      : Array.isArray(v)
        ? Number(v[0])
        : typeof v === 'string'
          ? Number(v.replace(/\s/g, '').replace(',', '.'))
          : NaN;
  return Number.isFinite(n) ? n : null;
};
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s.slice(0, 10) : null;
};
const links = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((x) => (typeof x === 'string' ? x : (x as { id?: string })?.id)).filter((x): x is string => !!x)
    : [];

export type PharmacyState = 'active' | 'ralenti' | 'endormie' | 'jamais';
export const PHARMACY_STATE_LABELS: Record<PharmacyState, string> = {
  active: 'Active (< 90 j)',
  ralenti: 'Ralentit (90-180 j)',
  endormie: 'Endormie (> 6 mois)',
  jamais: 'Jamais donné',
};

export interface GroupementPharmacy {
  airtableId: string;
  name: string;
  city: string | null;
  siren: string | null;
  contactName: string | null;
  phone: string | null;
  lastDonAt: string | null;
  value12m: number;
  state: PharmacyState;
  flagged: boolean; // « Usage - Statut = A contacter »
}

export interface GroupementRecord {
  airtableId: string;
  name: string;
  comment: string | null;
  pharmacies: GroupementPharmacy[];
  /** Metrics without the parts the platform adds from the cross-sell sync (satisfaction, billing). */
  metrics: Omit<GroupementHealthMetrics, 'negativeSatisfaction' | 'invoicesOverdue'>;
}

export function buildGroupements(
  input: {
    groupements: AirtableRow[];
    contracts: AirtableRow[];
    pharmacies: AirtableRow[];
    dons: AirtableRow[];
  },
  now: Date,
): GroupementRecord[] {
  const T = GROUPEMENT_TABLES;
  const nowMs = now.getTime();
  const D = 86_400_000;
  const in90 = (at: number) => nowMs - at <= 90 * D && at <= nowMs;
  const inPrev90 = (at: number) => nowMs - at > 90 * D && nowMs - at <= 180 * D;
  const in12m = (at: number) => nowMs - at <= 365 * D && at <= nowMs;

  // Donations: by SIREN (pharmacy activity) and by linked groupement (groupement value).
  const bySiren = new Map<string, { first: number; last: number; value12m: number }>();
  const byGroupement = new Map<
    string,
    { value90: number; valuePrev90: number; value12m: number; dons90: number }
  >();
  let net90 = 0;
  let netPrev90 = 0;
  for (const d of input.dons) {
    const at = Date.parse(day(d.fields[T.dons.f.date]) ?? str(d.fields[T.dons.f.created]) ?? '');
    if (!Number.isFinite(at)) continue;
    const value = num(d.fields[T.dons.f.value]) ?? 0;
    if (in90(at)) net90 += value;
    else if (inPrev90(at)) netPrev90 += value;
    const siren = sirenOf(d.fields[T.dons.f.siren]);
    if (siren) {
      const a = bySiren.get(siren) ?? { first: at, last: at, value12m: 0 };
      a.first = Math.min(a.first, at);
      a.last = Math.max(a.last, at);
      if (in12m(at)) a.value12m += value;
      bySiren.set(siren, a);
    }
    for (const g of links(d.fields[T.dons.f.groupement])) {
      const a = byGroupement.get(g) ?? { value90: 0, valuePrev90: 0, value12m: 0, dons90: 0 };
      if (in90(at)) {
        a.value90 += value;
        a.dons90 += 1;
      } else if (inPrev90(at)) a.valuePrev90 += value;
      if (in12m(at)) a.value12m += value;
      byGroupement.set(g, a);
    }
  }

  // Pharmacies by groupement.
  const pharmaciesOf = new Map<
    string,
    Array<GroupementPharmacy & { sold: boolean; firstAt: number | null }>
  >();
  for (const p of input.pharmacies) {
    const f = p.fields;
    const siren = sirenOf(f[T.pharmacies.f.siren]);
    const a = siren ? bySiren.get(siren) : undefined;
    const lastAge = a ? (nowMs - a.last) / D : null;
    const state: PharmacyState =
      lastAge === null ? 'jamais' : lastAge <= 90 ? 'active' : lastAge <= 180 ? 'ralenti' : 'endormie';
    const row = {
      airtableId: p.id,
      name: str(f[T.pharmacies.f.usageName]) ?? str(f[T.pharmacies.f.name]) ?? '(sans nom)',
      city: str(f[T.pharmacies.f.city]),
      siren,
      contactName:
        [str(f[T.pharmacies.f.firstName]), str(f[T.pharmacies.f.lastName])].filter(Boolean).join(' ') || null,
      phone: str(f[T.pharmacies.f.mobile]) ?? str(f[T.pharmacies.f.phone]),
      lastDonAt: a ? new Date(a.last).toISOString().slice(0, 10) : null,
      value12m: Math.round(a?.value12m ?? 0),
      state,
      flagged: (str(f[T.pharmacies.f.usageStatut]) ?? '').toLowerCase() === 'a contacter',
      sold: str(f[T.pharmacies.f.statut]) === 'Vendue',
      firstAt: a?.first ?? null,
    };
    for (const g of links(f[T.pharmacies.f.groupement]))
      pharmaciesOf.set(g, [...(pharmaciesOf.get(g) ?? []), row]);
  }

  // Reference trend = the MEDIAN groupement (≥ 3 of our pharmacies, ≥ 1 000 € the previous quarter), not the network
  // total: a few big groupements and the arrival of new clients would otherwise make every other one look like it falls.
  const trends = [...byGroupement.entries()]
    .filter(([g, v]) => v.valuePrev90 >= 1000 && (pharmaciesOf.get(g) ?? []).filter((p) => !p.sold).length >= 3)
    .map(([, v]) => v.value90 / v.valuePrev90 - 1)
    .sort((a, b) => a - b);
  const networkTrend = trends.length ? trends[Math.floor(trends.length / 2)]! : netPrev90 > 0 ? net90 / netPrev90 - 1 : null;

  // Latest contract per groupement (by start date).
  const contractOf = new Map<string, GroupementHealthMetrics['contract']>();
  for (const k of input.contracts) {
    const f = k.fields;
    const start = day(f[T.contracts.f.start]);
    const c = {
      label: str(f[T.contracts.f.label]),
      start,
      end: day(f[T.contracts.f.end]),
      renewed: (() => {
        const r = (str(f[T.contracts.f.renewed]) ?? '').toLowerCase();
        return r === 'oui' ? true : r === 'non' ? false : null;
      })(),
      autoRenewal: f[T.contracts.f.autoRenewal] === true,
      rate: num(f[T.contracts.f.rate]),
    };
    for (const g of links(f[T.contracts.f.groupement])) {
      const cur = contractOf.get(g);
      if (!cur || (start ?? '') > (cur.start ?? '')) contractOf.set(g, c);
    }
  }

  // Placeholder rows (« Non défini », « Aucun »…) gather pharmacies WITHOUT a groupement: not a partner to maintain.
  const placeholder = /^(non d[ée]fini|aucun|sans groupement|ind[ée]pendante?s?|inconnu|n\/?a|-)$/i;
  return input.groupements
    .filter((g) => !placeholder.test(str(g.fields[T.groupements.f.name]) ?? ''))
    .map((g): GroupementRecord => {
    const f = g.fields;
    const all = pharmaciesOf.get(g.id) ?? [];
    const ours = all.filter((p) => !p.sold);
    const v = byGroupement.get(g.id) ?? { value90: 0, valuePrev90: 0, value12m: 0, dons90: 0 };
    const top = ours.map((p) => p.value12m).sort((a, b) => b - a);
    const total12m = top.reduce((s, x) => s + x, 0);
    const remise = num(f[T.groupements.f.remise]);
    return {
      airtableId: g.id,
      name: str(f[T.groupements.f.name]) ?? '(sans nom)',
      comment: str(f[T.groupements.f.comment]),
      pharmacies: ours
        .map(({ sold: _s, firstAt: _f, ...p }) => p)
        .sort((a, b) => b.value12m - a.value12m || a.name.localeCompare(b.name, 'fr')),
      metrics: {
        pharmacies: ours.length,
        sold: all.length - ours.length,
        adherents: num(f[T.groupements.f.adherents]) || null,
        active90: ours.filter((p) => p.state === 'active').length,
        dormant: ours.filter((p) => p.state === 'endormie').length,
        neverDonated: ours.filter((p) => p.state === 'jamais').length,
        newPharmacies90: ours.filter((p) => p.firstAt !== null && in90(p.firstAt)).length,
        value90: Math.round(v.value90),
        valuePrev90: Math.round(v.valuePrev90),
        value12m: Math.round(v.value12m),
        dons90: v.dons90,
        networkTrend,
        top3Share: total12m > 0 ? top.slice(0, 3).reduce((s, x) => s + x, 0) / total12m : null,
        aContacter: ours.filter((p) => p.flagged).length,
        contract: contractOf.get(g.id) ?? null,
        remise: remise === null ? null : remise > 1 ? remise / 100 : remise,
        contractDonations: num(f[T.groupements.f.contractDonations]),
      },
    };
  });
}
