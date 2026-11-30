import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import type { GroupementRecord } from '@pg/connectors';
import { createDb, groupementHealth, storeGroupements, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const rec = (id: string, over: Partial<GroupementRecord['metrics']> = {}): GroupementRecord => ({
  airtableId: `recGH${STAMP}${id}`,
  name: `Groupement ${id}`,
  comment: null,
  pharmacies: [],
  metrics: {
    pharmacies: 10,
    sold: 0,
    adherents: 50,
    active90: 7,
    dormant: 0,
    neverDonated: 0,
    newPharmacies90: 1,
    value90: 9000,
    valuePrev90: 8000,
    value12m: 30000,
    dons90: 20,
    networkTrend: 0.1,
    top3Share: 0.4,
    aContacter: 0,
    contract: null,
    remise: null,
    contractDonations: null,
    ...over,
  },
});

describe.skipIf(!hasDb)('groupement health store (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  beforeAll(() => {
    ({ db, pool } = createDb());
  });
  afterAll(async () => {
    await db.delete(groupementHealth).where(like(groupementHealth.airtableRecordId, `recGH${STAMP}%`));
    await pool.end();
  });

  it('scores groupements, keeps the follow-up across syncs, and hides removed ones', async () => {
    const r = await storeGroupements(
      db,
      [rec('1'), rec('2', { value90: 0, valuePrev90: 0, active90: 0 })],
      new Date(),
      `recGH${STAMP}`,
    );
    expect([r.groupements, r.sain, r.action]).toEqual([2, 1, 1]);
    const [a] = await db
      .select()
      .from(groupementHealth)
      .where(eq(groupementHealth.airtableRecordId, `recGH${STAMP}1`));
    expect(a!.tier).toBe('sain');
    expect(a!.potential).toBe(40);
    await db.update(groupementHealth).set({ followUp: 'plan_action' }).where(eq(groupementHealth.id, a!.id));
    const r2 = await storeGroupements(db, [rec('1')], new Date(), `recGH${STAMP}`);
    expect(r2.removed).toBe(1);
    const [again] = await db.select().from(groupementHealth).where(eq(groupementHealth.id, a!.id));
    expect(again!.followUp).toBe('plan_action');
    const [b] = await db
      .select()
      .from(groupementHealth)
      .where(eq(groupementHealth.airtableRecordId, `recGH${STAMP}2`));
    expect(b!.removedAt).not.toBeNull();
  });
});
