import { z } from 'zod';

/**
 * Résultats growth (ADR 0018) — pure attribution and aggregation of growth meetings, shared by the API and the web
 * page (filters are applied in the browser, so the same function must give the same numbers on both sides).
 * Level 1 (family) comes from HubSpot's « Canal d'acquisition » (computed by Pharmagreen's workflows from the
 * Calendly UTMs). Level 2 (detail) comes from ordered, editable rules on the UTMs. Every row keeps its evidence.
 */

export const GROWTH_FAMILIES = [
  { key: 'site', label: 'Site web', color: '#0f9d6e' },
  { key: 'outbound', label: 'Outbound', color: '#7c6cf6' },
  { key: 'relance', label: 'Relance email', color: '#5bb63a' },
  { key: 'groupement', label: 'Groupement', color: '#3b82f6' },
  { key: 'social', label: 'Réseaux sociaux', color: '#ec7a3c' },
  { key: 'non_tracke', label: 'Non tracké', color: '#9aa3ad' },
] as const;
export type GrowthFamily = (typeof GROWTH_FAMILIES)[number]['key'];
export const GROWTH_FAMILY_LABEL = Object.fromEntries(GROWTH_FAMILIES.map((f) => [f.key, f.label])) as Record<GrowthFamily, string>;

/** HubSpot « canal_dacquisition » values (verified 2026-12-07) → family. */
export const CANAL_FAMILY: Record<string, GrowthFamily> = {
  site_seo: 'site',
  site_direct: 'site',
  site_referent: 'site',
  site_geo: 'site',
  outbound: 'outbound',
  relance_email: 'relance',
  partenaire: 'groupement',
  reseaux_sociaux: 'social',
  non_tracke: 'non_tracke',
};

/** When HubSpot says « non tracké » (or nothing) but the Calendly link carried a medium, the medium tells the family. */
export const MEDIUM_FAMILY: Record<string, GrowthFamily> = {
  groupement: 'groupement',
  partenaire: 'groupement',
  outbound: 'outbound',
  reponse: 'outbound',
  relance: 'relance',
  organic: 'site',
  referral: 'site',
  inbound: 'site',
  social: 'social',
};

/** One detail rule: every given condition must match (case-insensitive). The first matching rule wins. */
export const growthRuleSchema = z.object({
  id: z.string().min(1).max(40),
  canal: z.array(z.string().max(40)).max(20).optional(),
  medium: z.array(z.string().max(60)).max(20).optional(),
  source: z.array(z.string().max(60)).max(20).optional(),
  campaignContains: z.string().max(80).optional(),
  plannedBy: z.boolean().optional(),
  /** Label; `{source}`, `{campaign}`, `{content}` and `{step}` (M1, M2… read from utm_content or the campaign) are replaced. */
  label: z.string().min(1).max(80),
  call: z.boolean().optional(),
});
export type GrowthRule = z.infer<typeof growthRuleSchema>;
export const growthRulesSchema = z.array(growthRuleSchema).max(80);

export const DEFAULT_GROWTH_RULES: GrowthRule[] = [
  { id: 'simu-rappel', campaignContains: 'simu', medium: ['inbound'], label: 'Lead simulateur rappelé', call: true },
  { id: 'simu-seq', campaignContains: 'simu', medium: ['relance'], label: 'Séquence simulateur {step}' },
  { id: 'formulaire', campaignContains: 'formulaire', label: 'Formulaire site / contact' },
  { id: 'appel', campaignContains: 'appel', label: 'lemlist puis appel', call: true },
  { id: 'source-appel', canal: ['outbound'], source: ['appel'], label: 'lemlist puis appel', call: true },
  { id: 'source-appel-autre', source: ['appel'], label: 'Après un appel', call: true },
  { id: 'planned', canal: ['outbound'], plannedBy: true, label: 'lemlist puis appel', call: true },
  { id: 'reponse', medium: ['reponse'], label: 'Réponse au mail' },
  { id: 'outbound-lien', canal: ['outbound'], label: 'Lien Calendly du mail' },
  { id: 'seo', canal: ['site_seo'], label: 'SEO · {source}' },
  { id: 'direct', canal: ['site_direct'], label: 'Accès direct au site' },
  { id: 'referent', canal: ['site_referent'], label: 'Site référent · {source}' },
  { id: 'geo', canal: ['site_geo'], label: 'IA / GEO · {source}' },
  { id: 'groupement', medium: ['groupement'], label: 'Mailing groupement' },
  { id: 'partenaire', canal: ['partenaire'], label: 'Partenaire · {source}' },
  { id: 'social', canal: ['reseaux_sociaux'], label: 'Réseaux sociaux · {source}' },
];

export interface GrowthRowInput {
  canal: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  plannedBy: string | null;
  override?: { family?: GrowthFamily; detail?: string; call?: boolean } | null;
}

export interface GrowthAttribution {
  family: GrowthFamily;
  detail: string;
  call: boolean;
  /** Why (shown on hover / in the list). */
  evidence: string;
  ruleId: string | null;
  overridden: boolean;
}

const lc = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const PRETTY_SOURCE: Record<string, string> = { google: 'Google', bing: 'Bing', chatgpt: 'ChatGPT', perplexity: 'Perplexity', linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram', mjt: 'MJT', giropharm: 'Giropharm', lemlist: 'lemlist' };
const prettySource = (s: string | null) => (s ? (PRETTY_SOURCE[lc(s)] ?? cap(s.replace(/[_-]+/g, ' '))) : '');

function stepOf(r: GrowthRowInput): string {
  const m = /\bm\s?(\d)\b|(?:^|[_-])m(\d)(?:$|[_-])/i.exec(`${r.utmContent ?? ''} ${r.utmCampaign ?? ''}`);
  return m ? `M${m[1] ?? m[2]}` : '';
}

export function matchesRule(rule: GrowthRule, r: GrowthRowInput): boolean {
  if (rule.canal && !rule.canal.map(lc).includes(lc(r.canal))) return false;
  if (rule.medium && !rule.medium.map(lc).includes(lc(r.utmMedium))) return false;
  if (rule.source && !rule.source.map(lc).includes(lc(r.utmSource))) return false;
  if (rule.campaignContains && !lc(r.utmCampaign).includes(lc(rule.campaignContains))) return false;
  if (rule.plannedBy !== undefined && rule.plannedBy !== !!r.plannedBy) return false;
  return true;
}

export function attributeGrowth(r: GrowthRowInput, rules: GrowthRule[] = DEFAULT_GROWTH_RULES): GrowthAttribution {
  const fromCanal = CANAL_FAMILY[lc(r.canal)];
  const fromMedium = MEDIUM_FAMILY[lc(r.utmMedium)];
  const deduced = (!fromCanal || fromCanal === 'non_tracke') && !!fromMedium;
  const family: GrowthFamily = deduced ? fromMedium! : (fromCanal ?? 'non_tracke');
  const utm = [r.utmSource && `source ${r.utmSource}`, r.utmMedium && `medium ${r.utmMedium}`, r.utmCampaign && `campagne ${r.utmCampaign}`].filter(Boolean).join(', ');
  const baseEvidence = `HubSpot : canal « ${r.canal ?? 'vide'} »${deduced ? ` (déduit de l'UTM medium « ${r.utmMedium} »)` : ''}${utm ? ` · UTM ${utm}` : ' · aucun UTM'}${r.plannedBy ? ` · planifié par ${r.plannedBy}` : ''}`;
  const rule = family === 'non_tracke' && !r.utmCampaign ? undefined : rules.find((x) => matchesRule(x, r));
  let detail = rule
    ? rule.label
        .replace('{source}', prettySource(r.utmSource))
        .replace('{campaign}', r.utmCampaign ?? '')
        .replace('{content}', r.utmContent ?? '')
        .replace('{step}', stepOf(r))
        .replace(/\s*·\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim()
    : GROWTH_FAMILY_LABEL[family];
  if (!detail) detail = GROWTH_FAMILY_LABEL[family];
  const call = !!rule?.call || !!r.plannedBy || lc(r.utmCampaign).includes('appel') || lc(r.utmSource) === 'appel';
  const auto: GrowthAttribution = { family, detail, call, evidence: `${baseEvidence}${rule ? ` → règle « ${rule.id} »` : ''}`, ruleId: rule?.id ?? null, overridden: false };
  const o = r.override;
  if (!o) return auto;
  return { family: o.family ?? auto.family, detail: o.detail ?? auto.detail, call: o.call ?? auto.call, evidence: `Corrigé à la main (auto : ${auto.detail})`, ruleId: auto.ruleId, overridden: true };
}

// ─── Status (Calendly) ────────────────────────────────────────────────────────

export type GrowthStatus = 'a_venir' | 'honore' | 'absent' | 'annule' | 'inconnu';
export const GROWTH_STATUS_LABEL: Record<GrowthStatus, string> = { a_venir: 'À venir', honore: 'Honoré', absent: 'Absent', annule: 'Annulé', inconnu: 'Sans Calendly' };

export function growthStatus(r: { meetingAt: string | null; calStatus: string | null; calNoShow: boolean | null }, now: Date): GrowthStatus {
  if (!r.calStatus) return 'inconnu';
  if (r.calStatus === 'canceled') return 'annule';
  if (r.calNoShow) return 'absent';
  return r.meetingAt && Date.parse(r.meetingAt) > now.getTime() ? 'a_venir' : 'honore';
}

// ─── Aggregation ──────────────────────────────────────────────────────────────

export interface GrowthRow extends GrowthAttribution {
  id: string;
  date: string;
  segment: 'pharmacie' | 'association' | null;
  status: GrowthStatus;
  campaign: string | null;
  customer: boolean;
}

export interface GrowthAggregate {
  total: number;
  families: Array<{ key: GrowthFamily; label: string; color: string; count: number; pct: number; details: Array<{ label: string; count: number; call: boolean }> }>;
  headline: string;
  statuses: Record<GrowthStatus, number>;
  /** Meetings held ÷ meetings whose date has passed (held + no-show), null when unknown. */
  showRate: number | null;
  customers: number;
  weekly: Array<{ week: string } & Partial<Record<GrowthFamily, number>>>;
}

const pctOf = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

/** Monday (UTC) of the week of `iso`, as YYYY-MM-DD. */
export function weekOf(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

export function aggregateGrowth(rows: GrowthRow[]): GrowthAggregate {
  const total = rows.length;
  const families = GROWTH_FAMILIES.map((f) => {
    const mine = rows.filter((r) => r.family === f.key);
    const byDetail = new Map<string, { label: string; count: number; call: boolean }>();
    for (const r of mine) {
      const d = byDetail.get(r.detail) ?? { label: r.detail, count: 0, call: false };
      d.count += 1;
      d.call ||= r.call;
      byDetail.set(r.detail, d);
    }
    return { key: f.key, label: f.label, color: f.color, count: mine.length, pct: pctOf(mine.length, total), details: [...byDetail.values()].sort((a, b) => b.count - a.count) };
  })
    .filter((f) => f.count > 0)
    .sort((a, b) => b.count - a.count);
  const statuses = { a_venir: 0, honore: 0, absent: 0, annule: 0, inconnu: 0 } as Record<GrowthStatus, number>;
  for (const r of rows) statuses[r.status] += 1;
  const past = statuses.honore + statuses.absent;
  const weeks = new Map<string, Partial<Record<GrowthFamily, number>>>();
  for (const r of rows) {
    const w = weekOf(r.date);
    const cur = weeks.get(w) ?? {};
    cur[r.family] = (cur[r.family] ?? 0) + 1;
    weeks.set(w, cur);
  }
  return {
    total,
    families,
    headline: growthHeadline(families, total, rows.filter((r) => r.call).length),
    statuses,
    showRate: past ? statuses.honore / past : null,
    customers: rows.filter((r) => r.customer).length,
    weekly: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, v]) => ({ week, ...v })),
  };
}

/** « Site : 60 % des RDV. Outbound : 1 sur 4. Appel : 13 » — the two biggest families, then the calls. */
export function growthHeadline(families: GrowthAggregate['families'], total: number, calls: number): string {
  if (!total) return 'Aucun RDV sur la période.';
  const ratio = (p: number) => {
    for (const [n, d] of [[1, 2], [1, 3], [2, 3], [1, 4], [3, 4], [1, 5], [1, 10]] as const) if (Math.abs(p - (n / d) * 100) <= 2) return `${n} sur ${d}`;
    return `${p} %`;
  };
  const short = (l: string) => l.replace('Site web', 'Site');
  const parts: string[] = [];
  const [a, b] = families;
  if (a) parts.push(`${short(a.label)} : ${a.pct} % des RDV`);
  if (b) parts.push(`${short(b.label)} : ${ratio(b.pct)}`);
  if (calls) parts.push(`Appel : ${calls}`);
  return `${parts.join('. ')}.`;
}

// ─── Filters & saved views ────────────────────────────────────────────────────

export const growthFiltersSchema = z.object({
  period: z.enum(['month', 'last_month', 'quarter', '30d', '90d', 'year', 'custom']).default('month'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateMode: z.enum(['booked', 'meeting']).default('booked'),
  segment: z.enum(['pharmacie', 'association', 'all']).default('pharmacie'),
  families: z.array(z.enum(GROWTH_FAMILIES.map((f) => f.key) as [GrowthFamily, ...GrowthFamily[]])).max(10).default([]),
  statuses: z.array(z.enum(['a_venir', 'honore', 'absent', 'annule', 'inconnu'])).max(5).default([]),
  campaign: z.string().max(100).default(''),
  compare: z.boolean().default(true),
});
export type GrowthFilters = z.infer<typeof growthFiltersSchema>;

/** [from, to) of a period, in UTC days. Also returns the previous period of the same length (for comparison). */
export function growthRange(f: Pick<GrowthFilters, 'period' | 'from' | 'to'>, now: Date): { from: Date; to: Date; prevFrom: Date; prevTo: Date } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const today = Date.UTC(y, m, now.getUTCDate());
  const D = 86_400_000;
  let from: number;
  let to: number;
  switch (f.period) {
    case 'last_month': from = Date.UTC(y, m - 1, 1); to = Date.UTC(y, m, 1); break;
    case 'quarter': from = Date.UTC(y, Math.floor(m / 3) * 3, 1); to = Date.UTC(y, Math.floor(m / 3) * 3 + 3, 1); break;
    case '30d': from = today - 29 * D; to = today + D; break;
    case '90d': from = today - 89 * D; to = today + D; break;
    case 'year': from = Date.UTC(y, 0, 1); to = Date.UTC(y + 1, 0, 1); break;
    case 'custom':
      from = f.from ? Date.parse(`${f.from}T00:00:00Z`) : Date.UTC(y, m, 1);
      to = f.to ? Date.parse(`${f.to}T00:00:00Z`) + D : today + D;
      break;
    default: from = Date.UTC(y, m, 1); to = Date.UTC(y, m + 1, 1);
  }
  if (to <= from) to = from + D;
  const prevFrom = f.period === 'month' || f.period === 'last_month' ? Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth() - 1, 1) : from - (to - from);
  return { from: new Date(from), to: new Date(to), prevFrom: new Date(prevFrom), prevTo: new Date(from) };
}
