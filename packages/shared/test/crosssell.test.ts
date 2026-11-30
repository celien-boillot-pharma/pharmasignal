import { describe, expect, it } from 'vitest';
import { computeCrossSell, daysToClosing, type CrossSellMetrics } from '../src/crosssell.js';

const NOW = new Date('2026-12-01T10:00:00Z');
const base: CrossSellMetrics = {
  statut: 'Donatrice', vip: false, revenue: null, pharmacists: null, fiscalYearEnd: null, firstDonAt: null, lastDonAt: null,
  dons12m: 0, products12m: 0, value12m: 0, donsPrev12m: 0, valuePrev12m: 0, preClosingShare: null, categories12m: 0,
  visits: 0, lastVisitAt: null, calls: 0, antiGaspi: false, ecoLever: false, virtualPrinter: false, satisfaction: null,
  invoicesOverdue: 0, maxReminders: 0, newOwnerAt: null, followUp: null,
};
const keys = (m: CrossSellMetrics) => computeCrossSell(m, NOW).contributions.map((c) => c.key);

describe('cross-sell Exp-Easy scoring', () => {
  it('scores a big, loyal, active donor as a priority, with every point explained', () => {
    const r = computeCrossSell({ ...base, vip: true, revenue: 2_400_000, pharmacists: 4, firstDonAt: '2025-01-10', lastDonAt: '2026-11-02', dons12m: 6, products12m: 820, value12m: 26_000, valuePrev12m: 15_000, categories12m: 55, lastVisitAt: '2026-06-01', fiscalYearEnd: '02-28' }, NOW);
    expect(r.tier).toBe('prioritaire');
    expect(r.score).toBeGreaterThanOrEqual(55);
    expect(r.contributions.find((c) => c.key === 'ratio')?.label).toBe('Dons = 1,1 % du CA (pertes élevées)');
    expect(r.contributions.every((c) => c.label.length > 0 && c.why.length > 20)).toBe(true); // every point says why it matters
    expect(r.angle).toContain('2 600');
  });

  it('detects the « rush before closing » profile and the new owner, and picks the opener accordingly', () => {
    expect(keys({ ...base, dons12m: 1, preClosingShare: 0.9, products12m: 120 })).toContain('rush');
    expect(keys({ ...base, dons12m: 4, preClosingShare: 0.9 })).not.toContain('rush'); // regular donors are not « rush »
    const r = computeCrossSell({ ...base, newOwnerAt: '2026-10-01' }, NOW);
    expect(r.contributions[0]?.key).toBe('new_owner');
    expect(r.angle).toMatch(/Repreneur/);
  });

  it('turns a partner without donation into a reactivation angle, and penalizes churn, bad payers and unhappy clients', () => {
    expect(keys({ ...base, statut: 'Partenaire' })).toContain('reactivation');
    expect(keys({ ...base, statut: 'Donatrice', lastDonAt: '2025-06-01' })).toContain('churn');
    const bad = computeCrossSell({ ...base, lastDonAt: '2026-11-01', products12m: 400, value12m: 9000, invoicesOverdue: 2, satisfaction: 'negative' }, NOW);
    expect(bad.contributions.filter((c) => c.points < 0).map((c) => c.key).sort()).toEqual(['billing', 'unhappy']);
    expect(bad.score).toBe(0); // never negative
  });

  it('excludes clients already on Exp-Easy or not interested, but keeps their score visible', () => {
    const r = computeCrossSell({ ...base, lastDonAt: '2026-11-01', products12m: 400, followUp: 'client' }, NOW);
    expect([r.excluded, r.tier, r.excludedReason]).toEqual([true, 'exclu', 'Déjà client Exp-Easy']);
    expect(r.score).toBeGreaterThan(0);
    expect(computeCrossSell({ ...base, followUp: 'pas_interesse' }, NOW).excludedReason).toBe('Pas intéressé par Exp-Easy');
    expect(computeCrossSell({ ...base, statut: 'Vendue' }, NOW).excludedReason).toBe('Pharmacie vendue : plus cliente');
  });

  it('computes days to the next fiscal closing across the year end', () => {
    expect(daysToClosing('12-31', NOW)).toBe(30);
    expect(daysToClosing('03-31', NOW)).toBe(120);
    expect(daysToClosing('11-30', NOW)).toBe(364);
    expect(daysToClosing(null, NOW)).toBeNull();
  });
});
