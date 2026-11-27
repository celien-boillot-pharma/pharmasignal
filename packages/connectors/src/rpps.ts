import { normFiness, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ContactUpsert } from './types.js';

/**
 * Annuaire Santé / RPPS — public extraction "personne-activité" queried through the data.gouv TABULAR API
 * (no 833 MB download). Filter: sector SA33 (pharmacie d'officine) + role "Titulaire d'officine".
 * Link to the pharmacy: "Numéro FINESS site" = FINESS numFinessEge (docs/SOURCES.md, verified 2026-11-25/27).
 */

export const RPPS_RESOURCE = 'fffda7e9-0ea2-4c35-bba0-4496f3af935d';
const BASE = `https://tabular-api.data.gouv.fr/api/resources/${RPPS_RESOURCE}/data/`;
const PAGE_SIZE = 200;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Row = Record<string, string | number | null>;
interface Page {
  data: Row[];
  meta: { page: number; page_size: number; total: number };
  links: { next: string | null };
}

const s = (v: unknown): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
const cap = (v: string | null) => (v ? v.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : v);

export function rppsUrl(page: number, role = "Titulaire d'officine"): string {
  const q = new URLSearchParams({ "Code secteur d'activité__exact": 'SA33', 'Libellé rôle__exact': role, page_size: String(PAGE_SIZE), page: String(page) });
  return `${BASE}?${q.toString()}`;
}

/** Pure mapper: one tabular row → contact (titulaire). */
export function mapRppsRow(r: Row): ContactUpsert | null {
  const finess = normFiness(r['Numéro FINESS site']);
  if (!finess) return null;
  const email = s(r['Adresse e-mail (coord. structure)'])?.toLowerCase() ?? null;
  return {
    finess,
    rpps: s(r['Identification nationale PP']),
    firstName: cap(s(r["Prénom d'exercice"])),
    lastName: cap(s(r["Nom d'exercice"])),
    role: 'titulaire',
    // Structure email/phone: useful to reach the pharmacy; not a personal email (data minimisation).
    email: email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null,
    phone: s(r['Téléphone (coord. structure)'])?.replace(/\s/g, '') ?? null,
    isDecisionMaker: true,
  };
}

export const rppsAdapter: ConnectorAdapter = {
  key: 'rpps',
  async health(ctx) {
    const p = await readJson<Page>(rppsUrl(1).replace(`page_size=${PAGE_SIZE}`, 'page_size=1'), { fetchImpl: ctx.fetch, retries: 1 });
    return { ok: true, message: `Annuaire Santé accessible : ${p.meta.total.toLocaleString('fr-FR')} titulaires d’officine.`, discovered: { total: p.meta.total } };
  },
  async run(ctx) {
    const out = emptyOutput();
    let page = 1;
    let total = 0;
    for (;;) {
      const p = await readJson<Page>(rppsUrl(page), { fetchImpl: ctx.fetch, signal: ctx.signal });
      total = p.meta.total;
      for (const r of p.data) {
        out.read += 1;
        const c = mapRppsRow(r);
        if (c) out.contacts.push(c);
      }
      if (!p.links.next || p.data.length === 0) break;
      page += 1;
      if (page % 20 === 0) ctx.log?.(`${out.read}/${total} lignes lues…`);
      await pause(150);
    }
    out.notes.push(`${out.read} lignes « Titulaire d’officine » lues (total annoncé ${total}), ${out.contacts.length} rattachables par FINESS.`);
    return out;
  },
};
