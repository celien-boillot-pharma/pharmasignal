import type { CrossSellMetrics } from '@pg/shared';
import { readJson } from './http.js';
import { airtableAuth } from './airtable.js';
import type { ConnectorContext } from './types.js';

/**
 * Cross-sell Exp-Easy (ADR 0015) — READ ONLY from the « Base prod » Airtable base: GET list-records only, never any
 * write (the Airtable access itself is read-scoped: data.records:read + schema.bases:read).
 * Universe = the table « pharmacies partenaires et donatrices » (our clients); nothing else is read as a target.
 * Fields are requested BY ID (`returnFieldsByFieldId`), so renaming a column in Airtable does not break the sync.
 * IDs verified on 2026-12-01 on the LIVE base « Base prod (17 novembre 2025) » (a copy of « Base prod » keeps the same
 * table and field IDs; « Groupement » is now text and « Anti Gaspi » the « Anti Gaspi ONLINE » counter).
 */

const BASE_URL = 'https://api.airtable.com/v0';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const CROSSSELL_TABLES = {
  clients: {
    id: 'tbl6dWnglWON0gBE5',
    f: {
      name: 'fld2uzsJDX54FsAd8', usageName: 'fldMrTS5JgWEmJBVI', city: 'fldJNlz5b8xg33cm0', department: 'fldCRkxZ8piS1tR6F', groupement: 'fldlHLP1F06aOMTEh',
      firstName: 'fldGoXheSAOE0ctMa', lastName: 'fldajTu9jcX9MyGFU', revenue: 'fldEkYuNVvCBLvTZe', email: 'fldQFAbxbtgPfil8p', phone: 'fld4zPug0Puj6UsY0',
      mobile: 'fld7mLGlsaOdWQKu3', siren: 'flddE1SmzwJFaZ9dT', closing: 'fld4x0Pr5OPKYPL8y', statut: 'fldQuboPAExrCiALF', firstDon: 'fldrrTl8wGEJNzfWV',
      lastDon: 'fldJ0EzmSn2p6ZwH3', lever: 'fldK6agGx3GGRlPC2', visits: 'fld2JgvdPOh0TmrLG', lastVisit: 'fldCybANaNDiVvEzn', calls: 'fldioWoQlbSCUFrcW',
      antiGaspi: 'fldpbc2JT2ecE1CU3', vip: 'fld8isYN7SYrL8B8Z', virtualPrinter: 'fldoqJXWAIqqDSko5',
    },
  },
  dons: {
    id: 'tbldzb64ismAWOayA',
    f: { created: 'fldu1hrNJcfVgdXVU', date: 'fldLYxbsbn6ZzYOCK', siren: 'flddfpvyCc8Gx1xbJ', value: 'fldsGGR3bYZ1vGsR5', products: 'fldCQd4hcuXwUvDOV', categories: 'fldYrm2Bhccb120AJ', satisfaction: 'fld2dQaBMLIhMsx9U' },
  },
  satisfaction: { id: 'tblznkbg4Q5x6lOVm', f: { don: 'fldcmsGUo0ZQMGeHx', date: 'fldLYlyXCy8ZLJFFe', status: 'fldphqSCEo2Qu7QZY' } },
  billing: { id: 'tblBi1BjXosS44Gm4', f: { status: 'fldvJXkTl77ASm0Ci', sent: 'fldcV7fMxJQkwIwdV', paid: 'fldi9bhyWmcKJIGer', reminders: 'fldLsnljAKKnD7vPM', tf: 'fldXtIdytWuI3Vov5' } },
  fiscal: { id: 'tblCFELRFzh8xGIpi', f: { siren: 'fldxHKPPR6lBqaf0V' } },
} as const;

export interface AirtableRow {
  id: string;
  fields: Record<string, unknown>;
}

/** Reads every record of a table (GET only), restricted to the listed field IDs. */
export async function readAirtableTable(ctx: ConnectorContext, baseId: string, table: { id: string; f: Record<string, string> }): Promise<AirtableRow[]> {
  const rows: AirtableRow[] = [];
  let offset: string | undefined;
  const fields = Object.values(table.f).map((id) => `fields%5B%5D=${id}`).join('&');
  do {
    const page = await readJson<{ records: AirtableRow[]; offset?: string }>(
      `${BASE_URL}/${baseId}/${table.id}?pageSize=100&returnFieldsByFieldId=true&${fields}${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`,
      { headers: await airtableAuth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal },
    );
    rows.push(...page.records);
    offset = page.offset;
    if (offset) await pause(220); // Airtable: 5 requests / s per base
  } while (offset);
  return rows;
}

// ─── Pure aggregation ───────────────────────────────────────────────────────────────────────────────────────────

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.length ? str(v[0]) : null;
  if (typeof v === 'object' && 'name' in (v as object)) return String((v as { name: unknown }).name).trim() || null;
  return null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/\s/g, '').replace(',', '.')) : Array.isArray(v) ? Number(v[0]) : NaN;
  return Number.isFinite(n) ? n : null;
};
/**
 * « Dernier CA connu » is typed inconsistently in Airtable (2026-12-01): mostly euros (3 100 000), sometimes millions
 * (« 3 ») or thousands, and 0 / empty when unknown. A pharmacy's revenue is never below 300 k€, which makes it safe.
 */
export function normalizeRevenue(v: number | null): number | null {
  if (v === null || !Number.isFinite(v) || v <= 0) return null;
  if (v < 100) return Math.round(v * 1_000_000);
  if (v < 300_000) return Math.round(v * 1_000);
  return Math.round(v);
}

export const sirenOf = (v: unknown): string | null => {
  const s = (str(v) ?? '').replace(/\D/g, '');
  return s.length === 9 ? s : s.length === 14 ? s.slice(0, 9) : s.length > 0 && s.length < 9 ? s.padStart(9, '0') : null;
};
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s.slice(0, 10) : null;
};
const truthy = (v: unknown) => {
  const s = (str(v) ?? '').toLowerCase();
  return !!s && !['non', 'no', 'false', '0', 'aucun'].includes(s);
};

export interface CrossSellClient {
  airtableId: string;
  name: string;
  city: string | null;
  department: string | null;
  groupement: string | null;
  siren: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  /** Metrics without the platform-side parts (pharmacists, new owner, follow-up), filled later. */
  metrics: Omit<CrossSellMetrics, 'pharmacists' | 'newOwnerAt' | 'followUp'>;
}

export function buildCrossSellClients(
  input: { clients: AirtableRow[]; dons: AirtableRow[]; satisfaction: AirtableRow[]; billing: AirtableRow[]; fiscal: AirtableRow[] },
  now: Date,
): CrossSellClient[] {
  const C = CROSSSELL_TABLES;
  const nowMs = now.getTime();
  const Y = 365 * 86_400_000;
  type Agg = { dons12m: number; products12m: number; value12m: number; donsPrev12m: number; valuePrev12m: number; cats: Set<string>; dates12m: Array<{ at: number; value: number }>; first: number | null; last: number | null };
  const bySiren = new Map<string, Agg>();
  const satisfactionByDon = new Map<string, { at: number; status: string | null }>();
  for (const s of input.satisfaction) {
    const st = str(s.fields[C.satisfaction.f.status]);
    const at = Date.parse(day(s.fields[C.satisfaction.f.date]) ?? '') || 0;
    for (const donId of (s.fields[C.satisfaction.f.don] as string[] | undefined) ?? []) satisfactionByDon.set(donId, { at, status: st });
  }
  const satisfactionBySiren = new Map<string, { at: number; status: string | null }>();

  for (const d of input.dons) {
    const siren = sirenOf(d.fields[C.dons.f.siren]);
    if (!siren) continue;
    const at = Date.parse(day(d.fields[C.dons.f.date]) ?? str(d.fields[C.dons.f.created]) ?? '');
    if (!Number.isFinite(at)) continue;
    const value = num(d.fields[C.dons.f.value]) ?? 0;
    const products = num(d.fields[C.dons.f.products]) ?? 0;
    const a = bySiren.get(siren) ?? { dons12m: 0, products12m: 0, value12m: 0, donsPrev12m: 0, valuePrev12m: 0, cats: new Set<string>(), dates12m: [], first: null, last: null };
    a.first = a.first === null ? at : Math.min(a.first, at);
    a.last = a.last === null ? at : Math.max(a.last, at);
    if (nowMs - at <= Y) {
      a.dons12m += 1;
      a.products12m += products;
      a.value12m += value;
      a.dates12m.push({ at, value });
      for (const c of (str(d.fields[C.dons.f.categories]) ?? '').split(/[\n,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)) a.cats.add(c);
    } else if (nowMs - at <= 2 * Y) {
      a.donsPrev12m += 1;
      a.valuePrev12m += value;
    }
    bySiren.set(siren, a);
    const sat = satisfactionByDon.get(d.id);
    if (sat && (!satisfactionBySiren.has(siren) || sat.at > satisfactionBySiren.get(siren)!.at)) satisfactionBySiren.set(siren, sat);
  }

  // Billing → SIREN through « Traitement fiscal » (its SIREN lookup). Overdue = sent more than 45 days ago, unpaid.
  const tfSiren = new Map(input.fiscal.map((t) => [t.id, sirenOf(t.fields[C.fiscal.f.siren])]));
  const billing = new Map<string, { overdue: number; reminders: number }>();
  for (const b of input.billing) {
    const status = (str(b.fields[C.billing.f.status]) ?? '').toLowerCase();
    if (status.includes('annul')) continue;
    const sirens = new Set(((b.fields[C.billing.f.tf] as string[] | undefined) ?? []).map((id) => tfSiren.get(id)).filter(Boolean) as string[]);
    const sent = Date.parse(day(b.fields[C.billing.f.sent]) ?? '');
    const paid = !!day(b.fields[C.billing.f.paid]) || status.includes('pay');
    const overdue = !paid && Number.isFinite(sent) && nowMs - sent > 45 * 86_400_000 ? 1 : 0;
    const reminders = num(b.fields[C.billing.f.reminders]) ?? 0;
    for (const s of sirens) {
      const cur = billing.get(s) ?? { overdue: 0, reminders: 0 };
      billing.set(s, { overdue: cur.overdue + overdue, reminders: Math.max(cur.reminders, paid ? 0 : reminders) });
    }
  }

  const satisfactionOf = (s: string | null): 'positive' | 'negative' | null => {
    const v = (s ?? '').toLowerCase();
    if (!v) return null;
    if (/(insatisf|mécontent|mecontent|négati|negati|déçu|decu|plainte)/.test(v)) return 'negative';
    if (/(satisf|content|positi|très bien|ravi)/.test(v)) return 'positive';
    return null;
  };

  return input.clients.map((r): CrossSellClient => {
    const f = r.fields;
    const siren = sirenOf(f[C.clients.f.siren]);
    const a = siren ? bySiren.get(siren) : undefined;
    const closing = day(f[C.clients.f.closing]);
    const fiscalYearEnd = closing ? closing.slice(5) : null;
    // Share of the 12-month value donated within 60 days before a fiscal closing.
    let preClosingShare: number | null = null;
    if (a && fiscalYearEnd && a.value12m > 0) {
      const [mm, dd] = fiscalYearEnd.split('-').map(Number) as [number, number];
      const near = a.dates12m.filter((x) => {
        const dt = new Date(x.at);
        for (const y of [dt.getUTCFullYear(), dt.getUTCFullYear() + 1]) {
          const diff = (Date.UTC(y, mm - 1, dd) - x.at) / 86_400_000;
          if (diff >= 0 && diff <= 60) return true;
        }
        return false;
      });
      preClosingShare = near.reduce((s, x) => s + x.value, 0) / a.value12m;
    }
    const lever = ((f[C.clients.f.lever] as unknown[] | undefined) ?? []).map((x) => (str(x) ?? '').toLowerCase()).join(' ');
    const b = siren ? billing.get(siren) : undefined;
    const sat = siren ? satisfactionBySiren.get(siren) : undefined;
    const first = a?.first ?? (Date.parse(day(f[C.clients.f.firstDon]) ?? '') || null);
    const last = a?.last ?? (Date.parse(day(f[C.clients.f.lastDon]) ?? '') || null);
    return {
      airtableId: r.id,
      name: str(f[C.clients.f.usageName]) ?? str(f[C.clients.f.name]) ?? '(sans nom)',
      city: str(f[C.clients.f.city]),
      department: str(f[C.clients.f.department]),
      groupement: str(f[C.clients.f.groupement]),
      siren,
      contactName: [str(f[C.clients.f.firstName]), str(f[C.clients.f.lastName])].filter(Boolean).join(' ') || null,
      email: str(f[C.clients.f.email])?.toLowerCase() ?? null,
      phone: str(f[C.clients.f.mobile]) ?? str(f[C.clients.f.phone]),
      metrics: {
        statut: str(f[C.clients.f.statut]),
        vip: truthy(f[C.clients.f.vip]),
        revenue: normalizeRevenue(num(f[C.clients.f.revenue])),
        fiscalYearEnd,
        firstDonAt: first ? new Date(first).toISOString().slice(0, 10) : null,
        lastDonAt: last ? new Date(last).toISOString().slice(0, 10) : null,
        dons12m: a?.dons12m ?? 0,
        products12m: Math.round(a?.products12m ?? 0),
        value12m: Math.round(a?.value12m ?? 0),
        donsPrev12m: a?.donsPrev12m ?? 0,
        valuePrev12m: Math.round(a?.valuePrev12m ?? 0),
        preClosingShare,
        categories12m: a?.cats.size ?? 0,
        visits: num(f[C.clients.f.visits]) ?? 0,
        lastVisitAt: day(f[C.clients.f.lastVisit]),
        calls: num(f[C.clients.f.calls]) ?? 0,
        // « Anti Gaspi ONLINE » is 1 for 96 % of the clients (2026-12-01): not a signal. Only a linked anti-gaspi visit counts.
        antiGaspi: Array.isArray(f[C.clients.f.antiGaspi]) && (f[C.clients.f.antiGaspi] as unknown[]).length > 0,
        ecoLever: /ecolog|écolog|gaspi/.test(lever),
        virtualPrinter: truthy(f[C.clients.f.virtualPrinter]),
        satisfaction: satisfactionOf(sat?.status ?? null),
        invoicesOverdue: b?.overdue ?? 0,
        maxReminders: b?.reminders ?? 0,
      },
    };
  });
}
