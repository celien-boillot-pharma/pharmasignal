import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
// stream-chain / stream-json are CommonJS: use default imports for native ESM interop.
import StreamChain from 'stream-chain';
import StreamJson from 'stream-json';
import PickModule from 'stream-json/filters/Pick.js';
import StreamArrayModule from 'stream-json/streamers/StreamArray.js';

const { chain } = StreamChain;
const { parser } = StreamJson;
const { pick } = PickModule;
const { streamArray } = StreamArrayModule;
import { readJson, readRequest } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext, type OrgUpsert } from './types.js';

/**
 * FINESS — official daily JSON feed on data.gouv.fr (schema: ansforge/finess schema-structures-v1.json).
 * Public open data, no account. Read-only by construction (GET only).
 */

const DATASET_API = 'https://www.data.gouv.fr/api/1/datasets/finess-structures-1/';
export const PHARMACY_CATEGORIES = new Set(['620']); // 641 = antenne, 627 = propharmacie (not included)

interface Resource {
  title: string;
  url: string;
  filesize?: number;
  last_modified?: string;
}

export async function latestResource(fetchImpl?: typeof fetch): Promise<Resource> {
  const d = await readJson<{ resources: Resource[] }>(DATASET_API, { fetchImpl });
  const sorted = [...d.resources].sort((a, b) => (b.last_modified ?? '').localeCompare(a.last_modified ?? ''));
  const daily = sorted.find((r) => /journalier/i.test(r.title));
  const monthly = sorted.find((r) => /mensuel/i.test(r.title));
  const r = daily ?? monthly;
  if (!r) throw new Error('Aucune ressource FINESS trouvée sur data.gouv.fr');
  return r;
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Department from INSEE commune code (2A/2B Corsica, 97x overseas). */
export function departmentFromInsee(cog: string | null, postalCode: string | null): string | null {
  const c = cog ?? '';
  if (/^97\d/.test(c)) return c.slice(0, 3);
  if (/^2[AB]/i.test(c)) return c.slice(0, 2).toUpperCase();
  if (/^\d{5}$/.test(c)) return c.slice(0, 2);
  const p = postalCode ?? '';
  if (/^97\d/.test(p)) return p.slice(0, 3);
  return /^\d{5}$/.test(p) ? p.slice(0, 2) : null;
}

/** Pure mapper: one EJ (pmej item) → pharmacy establishments (EGE of category 620). */
export function mapPmej(pmej: Json, now: Date = new Date()): OrgUpsert[] {
  const ej = (pmej.informationsGeneralesPMEJ ?? {}) as Json;
  const out: OrgUpsert[] = [];
  for (const ege of (pmej.ege as Json[] | undefined) ?? []) {
    const cat = str(ege.categorieentiteGeographiqueExercice);
    if (!cat || !PHARMACY_CATEGORIES.has(cat)) continue;
    const info = (ege.informationsGeneralesEGE ?? {}) as Json;
    const finessEt = str(info.numFinessEge);
    if (!finessEt) continue;
    const addr = ((ege.adresse as Json[] | undefined) ?? [])[0] ?? {};
    const geo = (addr.coordonneesGeographique ?? {}) as Json;
    const contact = ((ege.contact as Json[] | undefined) ?? []).find((c) => ((c.typeContact as Json | undefined)?.roleContact ?? '01') === '01');
    const tel = str(((contact?.telecom ?? {}) as Json).telephone);
    const postalCode = str(addr.codePostal);
    const inseeCode = str(addr.cogCommune);
    const line = [str(addr.numeroVoie), str(addr.typeVoie), str(addr.libelleVoie)].filter(Boolean).join(' ') || null;
    const city = str(addr.ligneAcheminement)?.replace(/^\d{5}\s*/, '') ?? null;
    const closedAt = str(info.dateFermeture);
    const etat = str(ege.etatObjet);
    // `etatObjet` dictionary is not fully documented (docs/SOURCES.md, À VÉRIFIER): a PAST closing date wins;
    // a future closing date is a scheduled closure — the pharmacy is still open until then.
    const closingPassed = !!closedAt && closedAt <= now.toISOString().slice(0, 10);
    const closed = closingPassed || (!closedAt && etat !== null && !/^(A|ACTIF|ACTIVE)$/i.test(etat));
    out.push({
      finessEt,
      finessEj: str(ej.numFinessPm),
      siret: str(info.siret)?.replace(/\D/g, '') ?? null,
      siren: str(ej.siren)?.replace(/\D/g, '') ?? null,
      name: str(info.nomEgeLong) ?? str(info.nomEgeCourt) ?? str(ej.denominationPm) ?? `Officine ${finessEt}`,
      legalName: str(ej.denominationPm) ?? str(ej.denominationLonguePmSmsse),
      addressLine: line,
      postalCode,
      city,
      inseeCode,
      department: departmentFromInsee(inseeCode, postalCode),
      lat: num(geo.directionLatitude),
      lng: num(geo.directionLongitude),
      phone: tel,
      status: closed ? 'closed' : 'active',
      openedAt: str(info.dateOuverture),
      closedAt,
      category: cat,
    });
  }
  return out;
}

/** Streams a FINESS JSON (optionally gzipped) and yields every pmej item. */
export async function* streamPmej(body: ReadableStream<Uint8Array> | NodeJS.ReadableStream, gzipped: boolean): AsyncGenerator<Json> {
  const source = ('getReader' in body ? Readable.fromWeb(body as never) : body) as Readable;
  const pipeline = chain([source, ...(gzipped ? [createGunzip()] : []), parser(), pick({ filter: 'pmej' }), streamArray()]);
  for await (const chunk of pipeline as AsyncIterable<{ key: number; value: Json }>) yield chunk.value;
}

export const finessAdapter: ConnectorAdapter = {
  key: 'finess',
  async health(ctx: ConnectorContext) {
    const r = await latestResource(ctx.fetch);
    const mb = r.filesize ? `${Math.round(r.filesize / 1e6)} Mo` : 'taille inconnue';
    return { ok: true, message: `Dernier fichier : ${r.title} (${mb}, ${r.last_modified?.slice(0, 10) ?? '?'})`, discovered: { resource: r } };
  },
  async run(ctx: ConnectorContext) {
    const out = emptyOutput();
    const r = await latestResource(ctx.fetch);
    ctx.log?.(`Téléchargement de ${r.title}…`);
    const res = await readRequest(r.url, { fetchImpl: ctx.fetch, timeoutMs: 15 * 60_000, retries: 2, signal: ctx.signal });
    if (!res.ok || !res.body) throw new Error(`Téléchargement FINESS impossible (HTTP ${res.status})`);
    for await (const pmej of streamPmej(res.body, /\.gz$/i.test(r.url) || /gzip/.test(res.headers.get('content-type') ?? ''))) {
      out.read += 1;
      out.organizations.push(...mapPmej(pmej));
    }
    out.notes.push(`${r.title} : ${out.read} entités juridiques lues, ${out.organizations.length} officines (catégorie 620).`);
    return out;
  },
};
