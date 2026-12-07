import { describe, expect, it } from 'vitest';
import { parisDay, toGrowthMeeting } from '../src/hubspot.js';

describe('HubSpot growth meetings (pure mapper)', () => {
  const ct = (p: Record<string, string | null>) => ({ id: '42', properties: p });
  it('keeps only contacts with an « Apporteur RDV » and a booking date', () => {
    expect(toGrowthMeeting(ct({ email: 'a@b.fr' }), null)).toBeNull();
    expect(toGrowthMeeting(ct({ apporteur_rdv: 'celien' }), null)).toBeNull();
    expect(toGrowthMeeting(ct({ apporteur_rdv: 'celien', date_rdv_celien: 'pas une date' }), null)).toBeNull();
  });
  it('maps the workflow properties, normalising case and empty strings', () => {
    const g = toGrowthMeeting(
      ct({ email: ' Pharma@Exemple.FR ', firstname: 'Christine', lastname: '', company: 'PHARMACIE DU PARC', associatedcompanyid: '99', apporteur_rdv: 'celien', segment_rdv: 'pharmacie', date_rdv_celien: '2026-11-02T13:44:05.807Z', canal_dacquisition: 'site_seo', calendly_utm_source: 'Google', calendly_utm_medium: 'organic', calendly_utm_campaign: 'pharma_site', calendly_utm_content: '', rdv_planifie_par: null, closedate: '' }),
      'Pharmacie du Parc (HubSpot)',
    )!;
    expect(g).toMatchObject({ hubspotContactId: '42', email: 'pharma@exemple.fr', lastName: null, companyName: 'Pharmacie du Parc (HubSpot)', hubspotCompanyId: '99', segment: 'pharmacie', canal: 'site_seo', utmSource: 'google', utmMedium: 'organic', utmCampaign: 'pharma_site', utmContent: null, customerAt: null });
    expect(g.bookedAt).toBe('2026-11-02T13:44:05.807Z');
    expect(toGrowthMeeting(ct({ apporteur_rdv: 'celien', date_rdv_celien: '2026-11-02', segment_rdv: 'Autre' }), null)!.segment).toBeNull();
  });
  it('keeps a midnight-Paris date on its Paris calendar day (never the previous month)', () => {
    expect(parisDay('2026-10-31T23:00:00.000Z')).toBe('2026-11-01T12:00:00.000Z'); // 1 Nov, winter time
    expect(parisDay('2026-10-05T22:00:00.000Z')).toBe('2026-10-06T12:00:00.000Z'); // summer time
    expect(parisDay('2026-11-02T13:44:05.807Z')).toBe('2026-11-02T13:44:05.807Z'); // a real time of day
  });
});
