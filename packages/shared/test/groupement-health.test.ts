import { describe, expect, it } from 'vitest';
import { computeGroupementHealth, type GroupementHealthMetrics } from '../src/groupement-health.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const base: GroupementHealthMetrics = {
  pharmacies: 20,
  sold: 0,
  adherents: null,
  active90: 12,
  dormant: 1,
  neverDonated: 1,
  newPharmacies90: 0,
  value90: 10_000,
  valuePrev90: 10_000,
  value12m: 40_000,
  dons90: 30,
  networkTrend: 0,
  top3Share: 0.3,
  negativeSatisfaction: 0,
  invoicesOverdue: 0,
  aContacter: 0,
  contract: null,
  remise: null,
  contractDonations: null,
};
const run = (m: Partial<GroupementHealthMetrics>) => computeGroupementHealth({ ...base, ...m }, NOW);
const keys = (m: Partial<GroupementHealthMetrics>) => run(m).contributions.map((c) => c.key);

describe('groupement health', () => {
  it('rates an active, growing groupement as healthy, every point explained', () => {
    const r = run({ value90: 15_000, active90: 14, newPharmacies90: 3 });
    expect(r.tier).toBe('sain');
    expect(r.score).toBeGreaterThanOrEqual(60);
    expect(r.alerts).toEqual([]);
    expect(r.contributions.every((c) => c.label.length > 0 && c.why.length > 20)).toBe(true);
  });

  it('compares the trend to the median groupement (seasonality is neutralized)', () => {
    // +5 % while the median groupement does +50 %: slower, but growing, so a mild point and never a « fall » alert.
    const r = run({ value90: 10_500, networkTrend: 0.5 });
    const t = r.contributions.find((c) => c.family === 'dynamique');
    expect([t?.key, t?.points]).toEqual(['trend_slow', -5]);
    expect(t?.label).toContain('groupement médian +50 %');
    expect(r.alerts).toEqual([]);
    // −30 % while the median does +10 %: a real fall, alert.
    expect(run({ value90: 7_000, networkTrend: 0.1 }).alerts).toEqual(['Dons en chute (−30 % sur 90 j)']);
    // −20 % while the network does −25 %: in line with the market.
    expect(
      run({ value90: 8_000, networkTrend: -0.25 }).contributions.find((c) => c.key === 'trend')?.points,
    ).toBe(5);
  });

  it('raises an alert and forces « Action » on a collapse, silence or a contract ending unrenewed', () => {
    expect(run({ value90: 3_000, networkTrend: 0 }).tier).toBe('action');
    const silent = run({ value90: 0, valuePrev90: 0, active90: 0 });
    expect(silent.alerts).toContain('Aucun don depuis 6 mois');
    expect(silent.tier).toBe('action');
    const ending = run({
      contract: {
        label: 'Contrat · 5 %',
        start: '2025-12-20',
        end: '2026-12-19',
        renewed: false,
        autoRenewal: false,
        rate: 5,
      },
    });
    expect(ending.tier).toBe('action');
    expect(ending.alerts[0]).toBe('Contrat à renouveler (dans 19 j)');
    expect(ending.action).toMatch(/renouveler le contrat/);
  });

  it('treats auto-renewal and renewed contracts mildly, expired ones as an alert', () => {
    const k = {
      label: null,
      start: '2025-12-20',
      end: '2026-12-19',
      renewed: false,
      autoRenewal: true,
      rate: 1,
    };
    expect(run({ contract: k }).contributions.find((c) => c.family === 'contrat')?.points).toBe(-5);
    expect(
      run({ contract: { ...k, renewed: true } }).contributions.find((c) => c.family === 'contrat')?.key,
    ).toBe('contract_ok');
    expect(run({ contract: { ...k, end: '2026-10-21', autoRenewal: false } }).alerts).toContain(
      'Contrat échu non renouvelé',
    );
    expect(keys({ contract: { ...k, end: '2027-09-01', renewed: false } })).not.toContain('contract_end'); // far away: nothing
  });

  it('penalizes dormant pharmacies, concentration, unhappiness and overdue invoices', () => {
    const k = keys({
      dormant: 6,
      top3Share: 0.8,
      negativeSatisfaction: 3,
      invoicesOverdue: 1,
      aContacter: 2,
      neverDonated: 5,
    });
    expect(k).toEqual(
      expect.arrayContaining(['dormant', 'concentration', 'unhappy', 'billing', 'flagged', 'never']),
    );
    expect(keys({ pharmacies: 4, top3Share: 0.95 })).not.toContain('concentration'); // too few pharmacies to mean anything
  });

  it('puts groupements with fewer than 3 of our pharmacies apart, and computes the potential', () => {
    expect(run({ pharmacies: 2, active90: 0, value90: 0, valuePrev90: 0 }).tier).toBe('petit');
    expect(run({ pharmacies: 2, value90: 0, valuePrev90: 0 }).alerts).toEqual([]); // no alert on tiny groupements
    expect(run({ adherents: 645, pharmacies: 234 }).potential).toBe(411);
    expect(run({ adherents: null }).potential).toBeNull();
  });

  it('marks a groupement that just started instead of a fake +∞ % trend', () => {
    const r = run({ valuePrev90: 0, value90: 2_000 });
    expect(r.contributions.find((c) => c.family === 'dynamique')?.key).toBe('starting');
  });
});
