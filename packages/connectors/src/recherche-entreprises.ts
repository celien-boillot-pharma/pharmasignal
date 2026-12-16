import { createHash } from 'node:crypto';
import { readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type OrgFact } from './types.js';

/**
 * API Recherche d'entreprises (DINUM, annuaire-entreprises.data.gouv.fr) — open, no account (docs/SOURCES.md, verified
 * 2026-11-25 and on real responses 2026-11-30). 7 req/s per IP: we stay around 4 req/s.
 * One pass per département over NAF 47.73Z, active legal units only, with `finances` and `dirigeants`.
 * Per company → facts matched by SIREN:
 *   - last published revenue (`finances[year].ca`; 0 or missing = confidential, ignored) and its year,
 *   - salaried headcount bracket,
 *   - a HASH of the registered managers: a new hash = a new manager (signal created by the platform). The names,
 *     birth dates and nationalities returned by the API are never stored nor logged.
 */

const BASE = 'https://recherche-entreprises.api.gouv.fr/search';
const PER_PAGE = 25;
const MAX_PAGE = 400; // 10 000 results per query
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const DEPARTEMENTS: readonly string[] = [
  ...Array.from({ length: 95 }, (_, i) => String(i + 1).padStart(2, '0')).filter((d) => d !== '20'),
  '2A', '2B', '971', '972', '973', '974', '976',
];

interface Dirigeant {
  type_dirigeant?: string;
  nom?: string | null;
  prenoms?: string | null;
  qualite?: string | null;
  siren?: string | null;
  denomination?: string | null;
  annee_de_naissance?: string | null;
}
export interface UniteLegale {
  siren: string;
  etat_administratif?: string;
  tranche_effectif_salarie?: string | null;
  date_mise_a_jour_rne?: string | null;
  finances?: Record<string, { ca?: number | null; resultat_net?: number | null }> | null;
  dirigeants?: Dirigeant[] | null;
}

const norm = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Order-independent fingerprint of the managers. Null when the registry lists none (nothing to compare). */
export function managersHash(d: Dirigeant[] | null | undefined): string | null {
  const keys = (d ?? [])
    .map((x) => (x.type_dirigeant === 'personne morale' ? `pm|${x.siren ?? norm(x.denomination)}` : `pp|${norm(x.nom)}|${norm(x.prenoms)}`))
    .filter((k) => k !== 'pp||' && k !== 'pm|')
    .sort();
  return keys.length ? createHash('sha256').update(keys.join('\n')).digest('hex') : null;
}

/** Who runs the pharmacy: a sole trader (no role) or a gérant / président / directeur général. Members of a
 * cooperative, board members and auditors are ignored. */
const LEAD_ROLE = /g[ée]rant|pr[ée]sident|directeur g[ée]n[ée]ral|titulaire|exploitant/i;
export const SENIOR_AGE = 60;

/** True when a person running the pharmacy is 60 or older (only this flag leaves the mapper, never the year). */
export function hasSeniorManager(d: Dirigeant[] | null | undefined, now: Date): boolean {
  const year = now.getUTCFullYear();
  return (d ?? []).some(
    (x) =>
      x.type_dirigeant === 'personne physique' &&
      (!x.qualite || LEAD_ROLE.test(x.qualite)) &&
      /^\d{4}$/.test(x.annee_de_naissance ?? '') &&
      year - Number(x.annee_de_naissance) >= SENIOR_AGE,
  );
}

/** Pure mapper: one legal unit → facts (no personal data). */
export function mapUniteLegale(u: UniteLegale, now = new Date()): OrgFact | null {
  if (!/^\d{9}$/.test(u.siren ?? '')) return null;
  const fact: OrgFact = { siret: u.siren };
  const years = Object.entries(u.finances ?? {})
    .filter(([y, f]) => /^\d{4}$/.test(y) && typeof f?.ca === 'number' && f.ca > 0)
    .sort(([a], [b]) => Number(b) - Number(a));
  if (years[0]) {
    fact.lastRevenue = Math.round(years[0][1].ca!);
    fact.revenueYear = Number(years[0][0]);
  }
  if (u.tranche_effectif_salarie && u.tranche_effectif_salarie !== 'NN') fact.headcountRange = u.tranche_effectif_salarie;
  const h = managersHash(u.dirigeants);
  if (h) {
    fact.managersHash = h;
    fact.managersChangedAt = u.date_mise_a_jour_rne ?? null;
  }
  if (hasSeniorManager(u.dirigeants, now)) fact.seniorManager = true;
  return fact;
}

export function rechercheUrl(departement: string, page: number): string {
  const q = new URLSearchParams({
    activite_principale: '47.73Z',
    etat_administratif: 'A',
    departement,
    minimal: 'true',
    include: 'finances,dirigeants',
    per_page: String(PER_PAGE),
    page: String(page),
  });
  return `${BASE}?${q.toString()}`;
}

const headers = { 'user-agent': 'pharmagreen-signals/1.0 (outil interne de prospection B2B)' };

export const rechercheEntreprisesAdapter: ConnectorAdapter = {
  key: 'recherche_entreprises',
  async health(ctx) {
    const r = await readJson<{ total_results: number }>(rechercheUrl('75', 1).replace(`per_page=${PER_PAGE}`, 'per_page=1'), { fetchImpl: ctx.fetch, headers, retries: 1 });
    return { ok: true, message: `API accessible : ${r.total_results.toLocaleString('fr-FR')} pharmacies actives à Paris (NAF 47.73Z).`, discovered: { paris: r.total_results } };
  },
  async run(ctx) {
    const out = emptyOutput();
    const facts: OrgFact[] = [];
    let withRevenue = 0;
    for (const dep of DEPARTEMENTS) {
      for (let page = 1; page <= MAX_PAGE; page++) {
        const r = await readJson<{ results: UniteLegale[]; total_pages: number }>(rechercheUrl(dep, page), { fetchImpl: ctx.fetch, headers, signal: ctx.signal });
        for (const u of r.results) {
          out.read += 1;
          const f = mapUniteLegale(u);
          if (!f) continue;
          if (f.lastRevenue) withRevenue += 1;
          facts.push(f);
        }
        await pause(250);
        if (page >= r.total_pages || r.results.length < PER_PAGE) break;
      }
      ctx.log?.(`Département ${dep} : ${out.read} entreprises lues`);
    }
    out.orgFacts = facts;
    out.notes.push(`${out.read} pharmacies actives lues (NAF 47.73Z), ${withRevenue} avec un CA publié. Rattachement par SIREN ; les noms des dirigeants ne sont jamais conservés (empreinte seulement).`);
    return out;
  },
};
