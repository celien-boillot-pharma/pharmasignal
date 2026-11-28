import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORING_CONFIG,
  computeFit,
  computeScore,
  daysUntilNextFiscalYearEnd,
  decayedValue,
  formatContribution,
  scoringConfigSchema,
  type OrganizationInput,
  type ScoringConfig,
  type SignalInput,
} from '../src/index.js';

const NOW = new Date('2026-11-25T10:00:00Z');
const daysAgo = (d: number): Date => new Date(NOW.getTime() - d * 86_400_000);

/** Config used by docs/SCORING.md examples: covered departments + one partner groupement. */
const CFG: ScoringConfig = {
  ...DEFAULT_SCORING_CONFIG,
  fit: {
    ...DEFAULT_SCORING_CONFIG.fit,
    coveredDepartments: ['69', '01', '33'],
    partnerGroupements: ['Giphar'],
  },
};

const org = (o: Partial<OrganizationInput> & { id: string }): OrganizationInput => ({
  status: 'active',
  lastRevenue: null,
  pharmacistCount: null,
  groupement: null,
  department: null,
  fiscalYearEnd: null,
  dataQualityScore: null,
  targetContact: null,
  ...o,
});
let seq = 0;
const sig = (typeKey: string, ageDays: number): SignalInput => ({ id: `s${++seq}`, typeKey, occurredAt: daysAgo(ageDays) });

describe('decay & windows', () => {
  it('halves the points after one half-life', () => {
    expect(decayedValue(40, 60, 60)).toBeCloseTo(20, 10);
    expect(decayedValue(40, 0, 60)).toBe(40);
    expect(decayedValue(-20, 500, null)).toBe(-20);
  });
  it('computes days until next fiscal year end, rolling over the year', () => {
    expect(daysUntilNextFiscalYearEnd('12-31', NOW)).toBe(36);
    expect(daysUntilNextFiscalYearEnd('11-25', NOW)).toBe(0);
    expect(daysUntilNextFiscalYearEnd('11-24', NOW)).toBe(364);
    expect(daysUntilNextFiscalYearEnd('02-29', NOW)).toBe(95); // 2027 has no Feb 29 → Feb 28
    expect(daysUntilNextFiscalYearEnd('13-01', NOW)).toBeNull();
    expect(daysUntilNextFiscalYearEnd('garbage', NOW)).toBeNull();
  });
});

describe('docs/SCORING.md examples (regression)', () => {
  it('1. Pharmacie des Tilleuls — new owner, family dedup, hard trigger', () => {
    const r = computeScore(
      org({
        id: 'tilleuls', lastRevenue: 1_600_000, pharmacistCount: 2, department: '69', dataQualityScore: 85,
        targetContact: { emailStatus: 'valid', hasLinkedin: true, hasDirectPhone: false },
      }),
      [sig('ownership_change_bodacc', 12), sig('ownership_change_rpps', 10), sig('linkedin_new_owner', 20)],
      CFG, NOW,
    );
    expect(r.fit).toBe(66);
    expect(r.intent).toBe(40);
    expect(r.total).toBe(50);
    expect(r.temperature).toBe('hot');
    expect(r.hardTriggers.map((h) => h.typeKey)).toEqual(['ownership_change_rpps', 'ownership_change_bodacc']);
    const counted = r.explanation.filter((c) => c.axis === 'intent' && c.counted);
    expect(counted).toHaveLength(1);
    expect(counted[0]?.key).toBe('ownership_change_rpps');
    expect(counted[0]?.value).toBe(40.1);
    expect(r.explanation.filter((c) => c.reason === 'family')).toHaveLength(2);
  });

  it('2. Pharmacie du Marché — fiscal window + click + opens → warm', () => {
    const r = computeScore(
      org({
        id: 'marche', lastRevenue: 800_000, pharmacistCount: 1, groupement: 'GIPHAR', department: '01',
        fiscalYearEnd: '12-31', dataQualityScore: 90,
        targetContact: { emailStatus: 'valid', hasLinkedin: false, hasDirectPhone: true },
      }),
      [sig('email_click', 4), sig('email_open', 2), sig('email_open', 5)],
      CFG, NOW,
    );
    expect(r.fit).toBe(69);
    expect(r.intent).toBe(43);
    expect(r.total).toBe(53);
    expect(r.temperature).toBe('warm');
    const win = r.explanation.find((c) => c.key === 'fiscal_year_end_window');
    expect(win?.value).toBe(30);
    expect(win?.detail).toContain('dans 36 j');
  });

  it('3. Grande Pharmacie de la Gare — simulator completed → hot', () => {
    const r = computeScore(
      org({
        id: 'gare', lastRevenue: 2_900_000, pharmacistCount: 4, department: '33', dataQualityScore: 95,
        targetContact: { emailStatus: 'valid', hasLinkedin: true, hasDirectPhone: true },
      }),
      [sig('simulator_completed', 3), sig('key_page_visit', 3), sig('deep_session', 3)],
      CFG, NOW,
    );
    expect(r.fit).toBe(85);
    expect(r.intent).toBe(71);
    expect(r.total).toBe(77);
    expect(r.temperature).toBe('hot');
  });

  it('4. Pharmacie Saint-Jean — negative intent clamped to 0, raw kept', () => {
    const r = computeScore(
      org({
        id: 'stjean', lastRevenue: 1_300_000, pharmacistCount: 2, department: '13', dataQualityScore: 80,
        targetContact: { emailStatus: 'valid', hasLinkedin: true, hasDirectPhone: false },
      }),
      [sig('not_interested', 40), sig('contact_fatigue', 18), sig('job_offer', 10)],
      CFG, NOW,
    );
    expect(r.fit).toBe(51);
    expect(r.intent).toBe(0);
    expect(r.intentRaw).toBe(-34.5);
    expect(r.total).toBe(20);
    expect(r.temperature).toBe('cold');
  });

  it('5. Pharmacie Nouvelle des Halles — low fit but opening hard trigger', () => {
    const o = org({
      id: 'halles', pharmacistCount: 1, department: '59', dataQualityScore: 55,
      targetContact: { emailStatus: 'unknown', hasLinkedin: true, hasDirectPhone: true },
    });
    const signals = [sig('pharmacy_opening', 25), sig('job_offer', 8)];
    const r = computeScore(o, signals, CFG, NOW);
    expect(r.fit).toBe(23);
    expect(r.intent).toBe(40);
    expect(r.total).toBe(33);
    expect(r.temperature).toBe('hot');
    // Proposal: minimum Fit for hard triggers → no longer hot.
    const strict = computeScore(o, signals, { ...CFG, hardTriggerMinFit: 30 }, NOW);
    expect(strict.hardTriggers[0]?.applied).toBe(false);
    expect(strict.temperature).toBe('cold');
  });
});

describe('caps, occurrences, edge cases', () => {
  const base = org({ id: 'x', department: '69', targetContact: { emailStatus: 'valid', hasLinkedin: true, hasDirectPhone: true } });

  it('counts at most 3 email opens', () => {
    const r = computeScore(base, [1, 1, 1, 1, 1].map((d) => sig('email_open', d)), CFG, NOW);
    expect(r.explanation.filter((c) => c.key === 'email_open' && c.counted)).toHaveLength(3);
    expect(r.explanation.filter((c) => c.reason === 'max_occurrences')).toHaveLength(2);
  });

  it('caps the web/email bucket at 40 points', () => {
    const r = computeScore(
      base,
      [sig('key_page_visit', 0), sig('deep_session', 0), sig('repeat_session', 0), sig('email_click', 0), sig('email_click', 0)],
      CFG, NOW,
    );
    // 20 + 10 + 10 + 12 + 12 = 64 → capped at 40
    expect(r.intentRaw).toBe(40);
    expect(r.explanation.some((c) => c.reason === 'bucket_cap')).toBe(true);
  });

  it('ignores negligible, future, unknown and disabled signals', () => {
    const cfg: ScoringConfig = {
      ...CFG,
      signalTypes: CFG.signalTypes.map((t) => (t.key === 'job_offer' ? { ...t, enabled: false } : t)),
    };
    const future: SignalInput = { id: 'f', typeKey: 'contact_form', occurredAt: new Date(NOW.getTime() + 86_400_000) };
    const r = computeScore(base, [sig('email_open', 60), future, sig('does_not_exist', 1), sig('job_offer', 1)], cfg, NOW);
    expect(r.intentRaw).toBe(0);
    expect(r.hardTriggers).toHaveLength(0);
    const reasons = r.explanation.filter((c) => c.axis === 'intent').map((c) => c.reason);
    expect(reasons).toEqual(expect.arrayContaining(['negligible', 'future', 'disabled']));
  });

  it('expires hard triggers after their TTL', () => {
    const r = computeScore(base, [sig('simulator_completed', 15)], CFG, NOW);
    expect(r.hardTriggers).toHaveLength(0);
    expect(computeScore(base, [sig('simulator_completed', 13)], CFG, NOW).hardTriggers).toHaveLength(1);
  });

  it('gives 0 outside the fiscal window', () => {
    const r = computeScore({ ...base, fiscalYearEnd: '12-05' }, [], CFG, NOW); // 10 days → after J-15
    const win = r.explanation.find((c) => c.key === 'fiscal_year_end_window');
    expect(win?.counted).toBe(false);
    expect(win?.reason).toBe('outside_window');
  });

  it('excludes closed pharmacies', () => {
    const r = computeScore({ ...base, status: 'closed' }, [sig('contact_form', 1)], CFG, NOW);
    expect(r.excluded).toBe(true);
    expect(r.temperature).toBe('cold');
    expect(r.hardTriggers).toHaveLength(0);
  });

  it('is deterministic', () => {
    const s = [sig('pharmacy_opening', 3), sig('email_click', 2)];
    expect(computeScore(base, s, CFG, NOW)).toEqual(computeScore(base, s, CFG, NOW));
  });

  it('warm when intent is high but fit is low', () => {
    const low = org({ id: 'low' });
    const r = computeScore(low, [sig('positive_reply', 8), sig('simulator_started', 0), sig('pharmacy_transfer', 0)], CFG, NOW);
    expect(r.intent).toBeGreaterThanOrEqual(50);
    expect(r.fit).toBeLessThan(40);
    expect(r.temperature).toBe('warm');
  });

  it('normalizes fit on 100 for custom weights', () => {
    const cfg = { ...CFG.fit, validEmail: 30 };
    const { fit } = computeFit(base, cfg);
    expect(fit).toBeGreaterThan(0);
    expect(fit).toBeLessThanOrEqual(100);
  });

  it('formats contributions for the UI', () => {
    const r = computeScore(base, [sig('ownership_change_bodacc', 12)], CFG, NOW);
    const c = r.explanation.find((x) => x.key === 'ownership_change_bodacc');
    expect(c && formatContribution(c)).toBe('+45 Cession de fonds (BODACC) (il y a 12 j, demi-vie 60 j → +39,2)');
  });

  it('rejects an invalid config (hard trigger without TTL)', () => {
    const bad = { ...CFG, signalTypes: [{ ...CFG.signalTypes[0], hardTriggerTtlDays: null }] };
    expect(scoringConfigSchema.safeParse(bad).success).toBe(false);
  });
});

import { buildVariables, validateVariables } from '../src/personalization.js';

describe('personalization (deterministic templates)', () => {
  const input = {
    contact: { firstName: 'Claire', lastName: 'Robert', email: 'c@x.test', emailStatus: 'valid', phone: null, linkedinUrl: null },
    organization: { name: 'Pharmacie du Soleil', city: 'Lyon', department: '69', groupement: null, fiscalYearEnd: '12-31' },
    score: { total: 80, temperature: 'hot' },
    topSignal: { key: 'ownership_change_rpps', label: 'Nouveau titulaire (RPPS)', occurredAt: '2026-11-10T00:00:00Z', excerpt: 'Nouveau titulaire rattaché' },
  };
  it('builds every lemlist variable from facts only', () => {
    const v = buildVariables(input);
    expect(v.icebreaker).toContain('Pharmacie du Soleil');
    expect(v.signalDate).toBe('10 novembre');
    expect(validateVariables(v, input.topSignal.excerpt).filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('flags empty, placeholder, forbidden and unverifiable content', () => {
    const issues = validateVariables({ firstName: '', companyName: 'X', email: 'a', icebreaker: 'Bonjour {{name}}', accroche: 'Offre gratuite : 3 000 € économisés' }, '');
    const msgs = issues.map((i) => i.message).join(' | ');
    expect(msgs).toContain('Variable vide');
    expect(msgs).toContain('Placeholder');
    expect(msgs).toContain('gratuit');
    expect(msgs).toContain('Chiffre non vérifiable');
  });
});

describe('personalization — fiscal window evidence', () => {
  it('does not flag the known closing date as an invented number', () => {
    const v = buildVariables({
      contact: { firstName: 'A', lastName: 'B', email: 'a@x.test', emailStatus: 'valid', phone: null, linkedinUrl: null },
      organization: { name: 'Pharmacie X', city: 'Nice', department: '06', groupement: null, fiscalYearEnd: '12-31' },
      score: { total: 50, temperature: 'warm' },
      topSignal: { key: 'fiscal_year_end_window', label: 'Clôture', occurredAt: null, excerpt: null },
    });
    expect(v.signalEvidence).toBe('Clôture d’exercice le 31/12');
    expect(validateVariables(v, v.signalEvidence)).toEqual([]);
  });
});

import { networkSentence } from '../src/personalization.js';

describe('local network (ADR 0012)', () => {
  const base = org({ id: 'n', lastRevenue: 2_500_000, pharmacistCount: 3, department: '69' });
  it('adds a light bonus outside the normalization, so other pharmacies are not diluted', () => {
    const none = computeFit(base, CFG.fit);
    const one = computeFit({ ...base, nearbyPartners: 1 }, CFG.fit);
    const three = computeFit({ ...base, nearbyPartners: 5 }, CFG.fit);
    expect(one.fit - none.fit).toBe(4);
    expect(three.fit - none.fit).toBe(6);
    expect(one.contributions.find((c) => c.key === 'nearby_partners')?.label).toBe('1 partenaire Pharmagreen à moins de 30 km');
  });
  it('never exceeds 100', () => {
    const full = org({ id: 'f', lastRevenue: 3e6, pharmacistCount: 4, groupement: 'Giphar', department: '69', dataQualityScore: 90, targetContact: { emailStatus: 'valid', hasLinkedin: true, hasDirectPhone: true }, nearbyPartners: 9 });
    expect(computeFit(full, CFG.fit).fit).toBe(100);
  });
  it('parses an older config without the nearbyPartners block (defaults)', () => {
    const { nearbyPartners: _n, ...oldFit } = DEFAULT_SCORING_CONFIG.fit;
    expect(scoringConfigSchema.parse({ ...DEFAULT_SCORING_CONFIG, fit: oldFit }).fit.nearbyPartners).toEqual({ radiusKm: 30, one: 4, three: 6 });
  });
  it('writes a sentence with counts and cities only, and lemlist variables that pass validation', () => {
    const o = { name: 'Pharmacie X', city: 'Lyon', department: '69', groupement: null, fiscalYearEnd: null };
    expect(networkSentence({ ...o, nearbyPartnersCount: 1, nearestPartnerCity: 'Villeurbanne', nearestPartnerKm: 4.2 })).toBe('Une pharmacie à Villeurbanne, à 4 km de chez vous, travaille déjà avec Pharmagreen.');
    expect(networkSentence({ ...o, nearbyPartnersCount: 7, nearestPartnerCity: 'Bron', nearestPartnerKm: 3 })).toBe('7 pharmacies autour de chez vous travaillent déjà avec Pharmagreen, dont une à Bron.');
    expect(networkSentence({ ...o, nearbyPartnersCount: 0, departmentPartnersCount: 12 })).toBe('12 pharmacies de votre département travaillent déjà avec Pharmagreen.');
    expect(networkSentence({ ...o, nearbyPartnersCount: 0, departmentPartnersCount: 0 })).toBe('');
    const v = buildVariables({
      contact: { firstName: 'A', lastName: 'B', email: 'a@x.test', emailStatus: 'valid', phone: null, linkedinUrl: null },
      organization: { ...o, nearbyPartnersCount: 7, nearestPartnerCity: 'Bron', nearestPartnerKm: 3, departmentPartnersCount: 12 },
      score: { total: 50, temperature: 'warm' },
      topSignal: { key: 'nearby_partner_added', label: 'Nouveau partenaire', occurredAt: null, excerpt: 'Une pharmacie partenaire de Pharmagreen à Bron (3 km)' },
    });
    expect(v.partenairesProches).toBe('7');
    expect(v.distancePartenaire).toBe('3');
    expect(v.icebreaker).toContain('Bron');
    // An accroche quoting the network numbers is not flagged as invented.
    expect(validateVariables({ ...v, accroche: `${v.phraseReseau} ${v.accroche}` }, v.signalEvidence)).toEqual([]);
  });
});
