import { FISCAL_WINDOW_SIGNAL } from './default-config.js';
import type {
  Contribution,
  FitConfig,
  HardTriggerResult,
  OrganizationInput,
  ScoreResult,
  ScoringConfig,
  SignalInput,
  SignalTypeConfig,
  Temperature,
} from './types.js';

const DAY_MS = 86_400_000;

export const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** Exponential decay: points × 0.5^(age / halfLife). halfLife null → no decay. */
export function decayedValue(points: number, ageDays: number, halfLifeDays: number | null): number {
  if (halfLifeDays === null) return points;
  return points * Math.pow(0.5, Math.max(0, ageDays) / halfLifeDays);
}

/** Number of whole days from `now` (UTC day) to the next occurrence of MM-DD (0 if today). */
export function daysUntilNextFiscalYearEnd(fiscalYearEnd: string, now: Date): number | null {
  const m = /^(\d{2})-(\d{2})$/.exec(fiscalYearEnd);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const occurrence = (year: number): number => {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return Date.UTC(year, month - 1, Math.min(day, lastDay));
  };
  let target = occurrence(now.getUTCFullYear());
  if (target < today) target = occurrence(now.getUTCFullYear() + 1);
  return Math.round((target - today) / DAY_MS);
}

const normalizeLabel = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Fit axis (0-100): static profile of the account. */
export function computeFit(org: OrganizationInput, cfg: FitConfig): { fit: number; contributions: Contribution[] } {
  const c: Contribution[] = [];
  const add = (key: string, label: string, points: number, detail?: string): void => {
    c.push({ axis: 'fit', key, label, points, value: points, counted: points !== 0, ...(detail ? { detail } : {}) });
  };

  const rev = org.lastRevenue;
  if (rev === null) add('revenue', 'CA inconnu', cfg.revenue.unknown);
  else if (rev > 2_000_000) add('revenue', 'CA > 2 M€', cfg.revenue.above2M);
  else if (rev >= 1_000_000) add('revenue', 'CA 1 à 2 M€', cfg.revenue.between1And2M);
  else add('revenue', 'CA < 1 M€', cfg.revenue.below1M);

  const n = org.pharmacistCount;
  if (n === null || n <= 0) add('pharmacists', 'Nombre de pharmaciens inconnu', 0);
  else if (n >= 3) add('pharmacists', `${n} pharmaciens`, cfg.pharmacists.threeOrMore);
  else if (n === 2) add('pharmacists', '2 pharmaciens', cfg.pharmacists.two);
  else add('pharmacists', '1 pharmacien', cfg.pharmacists.one);

  const partners = new Set(cfg.partnerGroupements.map(normalizeLabel));
  const isPartner = org.groupement !== null && partners.has(normalizeLabel(org.groupement));
  add('partner_groupement', isPartner ? `Groupement partenaire (${org.groupement})` : 'Pas de groupement partenaire', isPartner ? cfg.partnerGroupement : 0);

  const covered = org.department !== null && cfg.coveredDepartments.includes(org.department);
  add('covered_department', covered ? `Département couvert (${org.department})` : 'Département non couvert', covered ? cfg.coveredDepartment : 0);

  const tc = org.targetContact;
  add('valid_email', tc?.emailStatus === 'valid' ? 'Email du titulaire valide' : 'Pas d’email valide', tc?.emailStatus === 'valid' ? cfg.validEmail : 0);
  add('linkedin', tc?.hasLinkedin ? 'LinkedIn du titulaire trouvé' : 'LinkedIn non trouvé', tc?.hasLinkedin ? cfg.linkedin : 0);
  add('direct_phone', tc?.hasDirectPhone ? 'Téléphone direct' : 'Pas de téléphone direct', tc?.hasDirectPhone ? cfg.directPhone : 0);

  const q = org.dataQualityScore;
  const goodQuality = q !== null && q >= cfg.dataQuality.threshold;
  add('data_quality', `Qualité des données ${q ?? '?'} %`, goodQuality ? cfg.dataQuality.points : 0);

  // Local network bonus: not part of the maximum, so it never dilutes the other criteria (ADR 0012).
  const np = org.nearbyPartners ?? 0;
  const nb = cfg.nearbyPartners;
  const npPoints = np >= 3 ? nb.three : np >= 1 ? nb.one : 0;
  add('nearby_partners', np > 0 ? `${np} partenaire${np > 1 ? 's' : ''} Pharmagreen à moins de ${nb.radiusKm} km` : `Aucun partenaire à moins de ${nb.radiusKm} km`, npPoints, npPoints ? 'bonus réseau local' : undefined);

  const max =
    Math.max(cfg.revenue.above2M, cfg.revenue.between1And2M, cfg.revenue.below1M, cfg.revenue.unknown) +
    Math.max(cfg.pharmacists.threeOrMore, cfg.pharmacists.two, cfg.pharmacists.one) +
    cfg.partnerGroupement +
    cfg.coveredDepartment +
    cfg.validEmail +
    cfg.linkedin +
    cfg.directPhone +
    cfg.dataQuality.points;
  const raw = c.reduce((s, x) => s + x.value, 0);
  const fit = max > 0 ? Math.round(clamp((raw * 100) / max, 0, 100)) : 0;
  return { fit, contributions: c };
}

interface Candidate extends Contribution {
  raw: number;
  type: SignalTypeConfig;
}

function temperatureOf(fit: number, intent: number, hardTriggerApplied: boolean, cfg: ScoringConfig): Temperature {
  const t = cfg.temperature;
  if (hardTriggerApplied) return 'hot';
  if (intent >= t.hotIntentMin && fit >= t.hotFitMin) return 'hot';
  if (intent >= t.hotIntentMin && fit < t.hotFitMin) return 'warm';
  if (intent >= t.warmIntentMin && fit >= t.warmFitMin) return 'warm';
  return 'cold';
}

/**
 * Pure, deterministic scoring function. No I/O; `now` is injected.
 * See docs/SCORING.md for the business explanation.
 */
export function computeScore(
  org: OrganizationInput,
  signals: readonly SignalInput[],
  config: ScoringConfig,
  now: Date,
): ScoreResult {
  const base = { organizationId: org.id, configVersion: config.version, computedAt: now };

  if (org.status === 'closed') {
    return {
      ...base,
      excluded: true,
      excludedReason: 'Officine fermée',
      fit: 0,
      intent: 0,
      intentRaw: 0,
      total: 0,
      temperature: 'cold',
      hardTriggers: [],
      explanation: [],
    };
  }

  const { fit, contributions: fitContribs } = computeFit(org, config.fit);
  const types = new Map(config.signalTypes.map((t) => [t.key, t]));

  // 1. Raw contributions with decay.
  const candidates: Candidate[] = [];
  for (const s of signals) {
    const type = types.get(s.typeKey);
    if (!type || type.window) continue; // unknown types are ignored; window types are virtual
    const ageDays = (now.getTime() - s.occurredAt.getTime()) / DAY_MS;
    const raw = ageDays < 0 ? 0 : decayedValue(type.points, ageDays, type.halfLifeDays);
    const cand: Candidate = {
      axis: 'intent',
      key: type.key,
      label: type.label,
      points: type.points,
      value: raw,
      raw,
      counted: true,
      signalId: s.id,
      ageDays: Math.max(0, Math.floor(ageDays)),
      halfLifeDays: type.halfLifeDays,
      type,
    };
    if (!type.enabled) Object.assign(cand, { counted: false, reason: 'disabled' as const });
    else if (ageDays < 0) Object.assign(cand, { counted: false, reason: 'future' as const });
    candidates.push(cand);
  }

  // 2. Max occurrences per type (strongest first).
  const byType = Map.groupBy(candidates.filter((c) => c.counted), (c) => c.key);
  for (const list of byType.values()) {
    const max = list[0]?.type.maxOccurrences ?? null;
    if (max === null) continue;
    list.sort((a, b) => Math.abs(b.raw) - Math.abs(a.raw));
    list.slice(max).forEach((c) => Object.assign(c, { counted: false, reason: 'max_occurrences' as const }));
  }

  // 3. Families: one real-world event → only the strongest signal counts.
  const byFamily = Map.groupBy(
    candidates.filter((c) => c.counted && c.type.family !== null),
    (c) => c.type.family as string,
  );
  for (const list of byFamily.values()) {
    list.sort((a, b) => b.raw - a.raw);
    list.slice(1).forEach((c) => Object.assign(c, { counted: false, reason: 'family' as const }));
  }

  // 4. Negligible contributions.
  for (const c of candidates) {
    if (c.counted && Math.abs(c.raw) < config.negligibleThreshold) {
      Object.assign(c, { counted: false, reason: 'negligible' as const });
    }
  }

  // 5. Bucket caps (positive contributions only).
  const byBucket = Map.groupBy(
    candidates.filter((c) => c.counted && c.type.bucket !== null && c.raw > 0),
    (c) => c.type.bucket as string,
  );
  for (const [bucket, list] of byBucket) {
    const cap = config.bucketCaps[bucket];
    if (cap === undefined) continue;
    list.sort((a, b) => b.raw - a.raw);
    let acc = 0;
    for (const c of list) {
      if (acc >= cap) {
        Object.assign(c, { counted: false, reason: 'bucket_cap' as const });
      } else if (acc + c.raw > cap) {
        c.value = cap - acc;
        c.reason = 'bucket_cap';
        c.detail = `plafonné (catégorie ${bucket} ≤ ${cap})`;
        acc = cap;
      } else {
        acc += c.raw;
      }
    }
  }

  // 6. Virtual window signal (fiscal year end).
  const windowContribs: Contribution[] = [];
  for (const type of config.signalTypes) {
    if (!type.enabled || !type.window || type.key !== FISCAL_WINDOW_SIGNAL || !org.fiscalYearEnd) continue;
    const days = daysUntilNextFiscalYearEnd(org.fiscalYearEnd, now);
    if (days === null) continue;
    const inWindow = days <= type.window.startDaysBefore && days >= type.window.endDaysBefore;
    windowContribs.push({
      axis: 'intent',
      key: type.key,
      label: type.label,
      points: type.points,
      value: inWindow ? type.points : 0,
      counted: inWindow,
      halfLifeDays: null,
      detail: `clôture le ${org.fiscalYearEnd.split('-').reverse().join('/')}, dans ${days} j`,
      ...(inWindow ? {} : { reason: 'outside_window' as const }),
    });
  }

  const intentContribs: Contribution[] = [
    ...candidates.map(({ raw: _raw, type: _type, ...c }) => c),
    ...windowContribs,
  ];
  const intentRawExact = intentContribs.filter((c) => c.counted).reduce((s, c) => s + c.value, 0);
  const intentRaw = round1(intentRawExact);
  const intent = Math.round(clamp(intentRawExact, 0, 100));

  // 7. Hard triggers (most recent per type, within TTL).
  const hardTriggers: HardTriggerResult[] = [];
  const seen = new Set<string>();
  const htCandidates = signals
    .map((s) => ({ s, type: types.get(s.typeKey) }))
    .filter((x): x is { s: SignalInput; type: SignalTypeConfig } => !!x.type && x.type.enabled && x.type.isHardTrigger)
    .sort((a, b) => b.s.occurredAt.getTime() - a.s.occurredAt.getTime());
  for (const { s, type } of htCandidates) {
    if (seen.has(type.key) || s.occurredAt.getTime() > now.getTime()) continue;
    const expiresAt = new Date(s.occurredAt.getTime() + (type.hardTriggerTtlDays ?? 0) * DAY_MS);
    if (expiresAt.getTime() <= now.getTime()) continue;
    seen.add(type.key);
    hardTriggers.push({
      typeKey: type.key,
      label: type.label,
      signalId: s.id,
      expiresAt,
      applied: fit >= config.hardTriggerMinFit,
    });
  }

  const temperature = temperatureOf(fit, intent, hardTriggers.some((h) => h.applied), config);
  const w = config.totalWeights;
  const weightSum = w.fit + w.intent || 1;
  const total = Math.round((w.fit * fit + w.intent * intent) / weightSum);

  const explanation = [...fitContribs, ...intentContribs].map((c) => ({ ...c, value: round1(c.value) }));
  explanation.sort((a, b) =>
    a.axis === b.axis ? Number(b.counted) - Number(a.counted) || Math.abs(b.value) - Math.abs(a.value) : a.axis === 'fit' ? -1 : 1,
  );

  return { ...base, excluded: false, fit, intent, intentRaw, total, temperature, hardTriggers, explanation };
}

/** Human-readable one-liner, e.g. "+45 Cession de fonds (il y a 12 j, demi-vie 60 j → +39,2)". */
export function formatContribution(c: Contribution): string {
  const sign = (n: number): string => `${n > 0 ? '+' : ''}${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}`;
  if (c.axis === 'fit') return `${sign(c.value)} ${c.label}`;
  const parts: string[] = [];
  if (c.ageDays !== undefined) parts.push(`il y a ${c.ageDays} j`);
  if (c.halfLifeDays) parts.push(`demi-vie ${c.halfLifeDays} j`);
  if (c.detail) parts.push(c.detail);
  const ctx = parts.length ? ` (${parts.join(', ')} → ${sign(c.value)})` : '';
  return `${sign(c.points)} ${c.label}${ctx}`;
}
