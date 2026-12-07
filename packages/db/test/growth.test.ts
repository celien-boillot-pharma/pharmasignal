import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import type { GrowthMeetingFact } from '@pg/connectors';
import { createDb, growthMeetingRows, growthMeetings, meetings, storeGrowthMeetings, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const fact = (id: string, o: Partial<GrowthMeetingFact> = {}): GrowthMeetingFact => ({
  hubspotContactId: `gt${STAMP}${id}`, email: `gt${STAMP}${id}@example.test`, firstName: 'A', lastName: 'B', companyName: 'Pharmacie Test', hubspotCompanyId: null,
  apporteur: 'celien', segment: 'pharmacie', bookedAt: '2026-11-05T10:00:00.000Z', canal: 'site_seo', utmSource: 'google', utmMedium: 'organic', utmCampaign: 'pharma_site',
  utmContent: null, utmTerm: null, plannedBy: null, customerAt: null, ...o,
});

describe.skipIf(!hasDb)('growth meetings store (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  beforeAll(() => ({ db, pool } = createDb()));
  afterAll(async () => {
    await db.delete(growthMeetings).where(like(growthMeetings.hubspotContactId, `gt${STAMP}%`));
    await db.delete(meetings).where(like(meetings.externalId, `gt${STAMP}%`));
    await pool.end();
  });

  it('upserts, keeps the manual correction across syncs, hides what HubSpot no longer flags', async () => {
    expect(await storeGrowthMeetings(db, [fact('1'), fact('2')], new Date(), `gt${STAMP}`)).toEqual({ upserted: 2, removed: 0 });
    await db.update(growthMeetings).set({ override: { detail: 'Salon' } }).where(eq(growthMeetings.hubspotContactId, `gt${STAMP}1`));
    expect(await storeGrowthMeetings(db, [fact('1', { canal: 'outbound' })], new Date(), `gt${STAMP}`)).toEqual({ upserted: 1, removed: 1 });
    const [a] = await db.select().from(growthMeetings).where(eq(growthMeetings.hubspotContactId, `gt${STAMP}1`));
    expect([a!.canal, (a!.override as { detail: string }).detail, a!.removedAt]).toEqual(['outbound', 'Salon', null]);
  });

  it('joins the Calendly booking of the same email for the status and real meeting date', async () => {
    await storeGrowthMeetings(db, [fact('3', { bookedAt: '2026-11-10T09:00:00.000Z' })], new Date(), `gt${STAMP}3`);
    await db.insert(meetings).values({ source: 'calendly_asso', externalId: `gt${STAMP}inv`, eventName: 'Donateur - Prise de RDV', startTime: new Date('2026-11-14T08:00:00Z'), status: 'active', noShow: true, inviteeEmail: `gt${STAMP}3@example.test`, bookedAt: new Date('2026-11-10T09:00:30Z') });
    const rows = await growthMeetingRows(db, { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z'), dateMode: 'booked' });
    const r = rows.find((x) => x.hubspot_contact_id === `gt${STAMP}3`)!;
    expect([r.cal_source, r.cal_no_show, r.meeting_at?.slice(0, 10)]).toEqual(['calendly_asso', true, '2026-11-14']);
    const byMeeting = await growthMeetingRows(db, { from: new Date('2026-11-14T00:00:00Z'), to: new Date('2026-11-15T00:00:00Z'), dateMode: 'meeting' });
    expect(byMeeting.some((x) => x.hubspot_contact_id === `gt${STAMP}3`)).toBe(true);
  });
});
