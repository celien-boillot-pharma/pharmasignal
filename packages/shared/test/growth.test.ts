import { describe, expect, it } from 'vitest';
import { aggregateGrowth, attributeGrowth, growthHeadline, growthRange, growthStatus, type GrowthRow, type GrowthRowInput } from '../src/growth.js';

const row = (o: Partial<GrowthRowInput>): GrowthRowInput => ({ canal: null, utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, plannedBy: null, ...o });

describe('growth attribution', () => {
  it('maps HubSpot channels and UTMs to the two levels of the flow chart', () => {
    expect(attributeGrowth(row({ canal: 'site_seo', utmSource: 'google', utmMedium: 'organic', utmCampaign: 'pharma_site' }))).toMatchObject({ family: 'site', detail: 'SEO · Google', call: false });
    expect(attributeGrowth(row({ canal: 'site_direct', utmMedium: 'inbound', utmCampaign: 'pharma_site' })).detail).toBe('Accès direct au site');
    expect(attributeGrowth(row({ canal: 'site_referent', utmSource: 'mjt', utmMedium: 'referral' })).detail).toBe('Site référent · MJT');
    const simu = attributeGrowth(row({ canal: 'site_direct', utmMedium: 'inbound', utmCampaign: 'pharma_simulateur' }));
    expect([simu.family, simu.detail, simu.call]).toEqual(['site', 'Lead simulateur rappelé', true]);
    expect(attributeGrowth(row({ canal: 'relance_email', utmMedium: 'relance', utmCampaign: 'pharma_simulateur', utmContent: 'm2' })).detail).toBe('Séquence simulateur M2');
    expect(attributeGrowth(row({ canal: 'outbound', utmMedium: 'outbound', utmCampaign: 'pharma_perso_test_nov26' })).detail).toBe('Lien Calendly du mail');
    expect(attributeGrowth(row({ canal: 'outbound', utmMedium: 'reponse', utmCampaign: 'pharma_perso_test_nov26' })).detail).toBe('Réponse au mail');
    const call = attributeGrowth(row({ canal: 'outbound', utmMedium: 'outbound', utmCampaign: 'appel_outbound' }));
    expect([call.detail, call.call]).toEqual(['lemlist puis appel', true]);
    expect(attributeGrowth(row({ canal: 'outbound', utmMedium: 'outbound', plannedBy: 'Juliette Aronica' })).call).toBe(true);
    expect(attributeGrowth(row({ canal: 'outbound', utmSource: 'appel', utmMedium: 'outbound' }))).toMatchObject({ detail: 'lemlist puis appel', call: true });
    expect(attributeGrowth(row({ canal: 'partenaire', utmMedium: 'groupement', utmCampaign: 'pharma_mailing_bilan' })).detail).toBe('Mailing groupement');
  });

  it('deduces the family from the UTM medium when HubSpot says « non tracké »', () => {
    const a = attributeGrowth(row({ canal: 'non_tracke', utmMedium: 'groupement', utmCampaign: 'pharma_mailing_bilan_1an_partenariat' }));
    expect([a.family, a.detail]).toEqual(['groupement', 'Mailing groupement']);
    expect(a.evidence).toContain('déduit de l\'UTM');
  });

  it('never hides an untracked meeting and keeps the evidence', () => {
    const a = attributeGrowth(row({}));
    expect([a.family, a.detail]).toEqual(['non_tracke', 'Non tracké']);
    expect(a.evidence).toContain('aucun UTM');
    expect(attributeGrowth(row({ canal: 'site_seo', utmSource: 'google' })).evidence).toContain('règle « seo »');
  });

  it('lets a manual correction win, saying so', () => {
    const a = attributeGrowth(row({ canal: 'site_seo', utmSource: 'google', override: { family: 'outbound', detail: 'Salon', call: true } }));
    expect([a.family, a.detail, a.call, a.overridden]).toEqual(['outbound', 'Salon', true, true]);
    expect(a.evidence).toContain('SEO · Google');
  });
});

describe('growth aggregation', () => {
  const NOW = new Date('2026-12-07T10:00:00Z');
  const mk = (family: GrowthRow['family'], detail: string, n: number, extra: Partial<GrowthRow> = {}): GrowthRow[] =>
    Array.from({ length: n }, (_, i) => ({ id: `${detail}${i}`, family, detail, call: false, evidence: '', ruleId: null, overridden: false, date: '2026-11-1' + (i % 9) + 'T10:00:00Z', segment: 'pharmacie', status: 'honore', campaign: null, customer: false, ...extra }));

  it('builds the pie, the flow details, the headline and the show rate', () => {
    const rows = [...mk('site', 'SEO · Google', 35), ...mk('site', 'Accès direct au site', 20), ...mk('outbound', 'Lien Calendly du mail', 23, { call: true, status: 'absent' }), ...mk('relance', 'Séquence simulateur M1', 14)];
    const a = aggregateGrowth(rows);
    expect(a.total).toBe(92);
    expect(a.families.map((f) => [f.key, f.count, f.pct])).toEqual([['site', 55, 60], ['outbound', 23, 25], ['relance', 14, 15]]);
    expect(a.families[0]!.details[0]).toEqual({ label: 'SEO · Google', count: 35, call: false });
    expect(a.headline).toBe('Site : 60 % des RDV. Outbound : 1 sur 4. Appel : 23.');
    expect(a.showRate).toBeCloseTo(69 / 92);
    expect(a.weekly.length).toBeGreaterThan(0);
  });

  it('handles an empty period', () => {
    expect(aggregateGrowth([]).headline).toBe('Aucun RDV sur la période.');
    expect(growthHeadline([], 0, 0)).toBe('Aucun RDV sur la période.');
  });

  it('derives the Calendly status and the periods', () => {
    expect(growthStatus({ meetingAt: null, calStatus: null, calNoShow: null }, NOW)).toBe('inconnu');
    expect(growthStatus({ meetingAt: '2026-12-20T10:00:00Z', calStatus: 'active', calNoShow: false }, NOW)).toBe('a_venir');
    expect(growthStatus({ meetingAt: '2026-12-01T10:00:00Z', calStatus: 'active', calNoShow: true }, NOW)).toBe('absent');
    expect(growthStatus({ meetingAt: '2026-12-01T10:00:00Z', calStatus: 'canceled', calNoShow: false }, NOW)).toBe('annule');
    const lm = growthRange({ period: 'last_month' }, NOW);
    expect([lm.from.toISOString().slice(0, 10), lm.to.toISOString().slice(0, 10), lm.prevFrom.toISOString().slice(0, 10)]).toEqual(['2026-11-01', '2026-12-01', '2026-10-01']);
    const c = growthRange({ period: 'custom', from: '2026-11-10', to: '2026-11-19' }, NOW);
    expect([c.from.toISOString().slice(0, 10), c.to.toISOString().slice(0, 10), c.prevFrom.toISOString().slice(0, 10)]).toEqual(['2026-11-10', '2026-11-20', '2026-10-31']);
  });
});
