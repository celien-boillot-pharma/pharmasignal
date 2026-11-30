import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, createDb, ensureReferenceData, getActiveConfig, NEARBY_PARTNER_SIGNAL, organizations, refreshPartnerProximity, signals, systemState, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_prox_${STAMP}`;
const F = (n: number) => `P${STAMP}${String(n).padStart(2, '0')}`;
// Middle of the Atlantic: no demo pharmacy anywhere near, so the test only sees its own rows.
const org = (finessEt: string, lat: number, lng: number): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE PROXI ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '99999', city: `VILLE ${finessEt.slice(-2)}`, inseeCode: null, department: '99', lat, lng, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620',
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('partners nearby (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const ids: Record<string, string> = {};
  const makeClient = async (f: string) => db.update(organizations).set({ customerStatus: 'client' }).where(eq(organizations.finessEt, f));
  const row = async (f: string) => (await db.select().from(organizations).where(eq(organizations.finessEt, f)))[0]!;
  const nearbySignals = async () => db.select().from(signals).where(and(eq(signals.organizationId, ids.p!), eq(signals.signalTypeKey, NEARBY_PARTNER_SIGNAL)));

  let R = 5; // active radius (km), read from the scoring configuration
  const north = (km: number) => 45 + km / 111.2; // latitude offset from p, along a meridian
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    R = (await getActiveConfig(db)).fit.nearbyPartners.radiusKm;
    // p = prospect; c1 at 0.4 R; far at 1.8 R (outside); c2 at 0.25 R; c3 at 0.1 R.
    await applySyncOutput(db, SRC, out({ organizations: [org(F(1), 45, -30), org(F(2), north(0.4 * R), -30), org(F(3), north(1.8 * R), -30), org(F(4), north(0.25 * R), -30), org(F(5), north(0.1 * R), -30)] }));
    for (const [k, f] of Object.entries({ p: F(1), c1: F(2), far: F(3), c2: F(4), c3: F(5) })) ids[k] = (await row(f)).id;
    await makeClient(F(2));
    await makeClient(F(3));
  });
  afterAll(async () => {
    const all = Object.values(ids);
    await db.delete(signals).where(inArray(signals.organizationId, all));
    await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${all.join("','")}')`)}`);
    await db.delete(organizations).where(inArray(organizations.id, all));
    await db.delete(signals).where(like(signals.source, `${SRC}%`));
    await pool.end();
  });

  it('counts clients within the radius, nearest first, without a signal on the first computation', async () => {
    await refreshPartnerProximity(db);
    const p = await row(F(1));
    expect(p.nearbyPartnersCount).toBe(1); // c1 only, the one at 1.8 R is outside
    expect(p.nearestPartnerCity).toBe(`VILLE ${F(2).slice(-2)}`);
    expect(p.nearestPartnerKm).toBeGreaterThan(0.38 * R);
    expect(p.nearestPartnerKm).toBeLessThan(0.42 * R);
    expect(p.departmentPartnersCount).toBe(2);
    expect(await nearbySignals()).toHaveLength(0);
  });

  it('creates one signal per new partner, with city and distance but never the client name', async () => {
    await makeClient(F(4));
    const r = await refreshPartnerProximity(db);
    expect(r.signalsCreated).toBeGreaterThanOrEqual(1);
    const s = await nearbySignals();
    expect(s).toHaveLength(1);
    expect(s[0]!.evidence.excerpt).toContain(`VILLE ${F(4).slice(-2)}`);
    expect(s[0]!.evidence.excerpt).not.toContain('PHARMACIE PROXI');
    expect((await row(F(1))).nearbyPartnersCount).toBe(2);
    await refreshPartnerProximity(db); // idempotent
    expect(await nearbySignals()).toHaveLength(1);
  });

  it('takes a silent snapshot after a radius change (no wave of signals)', async () => {
    const [st] = await db.select().from(systemState).where(eq(systemState.key, 'proximity'));
    await db.update(systemState).set({ value: { ...(st!.value as object), radiusKm: 999 } }).where(eq(systemState.key, 'proximity'));
    await makeClient(F(5));
    await refreshPartnerProximity(db);
    expect(await nearbySignals()).toHaveLength(1);
    expect((await row(F(1))).nearbyPartnersCount).toBe(3);
  });

  it('treats a bulk arrival of clients as an import, not as news', async () => {
    const extra = Array.from({ length: 12 }, (_, i) => org(F(10 + i), north(0.05 * (i + 1) * R), -30));
    await applySyncOutput(db, SRC, out({ organizations: extra }));
    for (const o of extra) ids[o.finessEt!] = (await row(o.finessEt!)).id;
    await db.update(organizations).set({ customerStatus: 'client' }).where(inArray(organizations.finessEt, extra.map((o) => o.finessEt!)));
    const r = await refreshPartnerProximity(db);
    expect(r.bulkImport).toBe(true);
    expect(r.signalsCreated).toBe(0);
    expect(await nearbySignals()).toHaveLength(1);
    expect((await row(F(1))).nearbyPartnersCount).toBe(15);
  });

  it('never counts fictitious demo clients for a real pharmacy', async () => {
    await db.update(organizations).set({ isDemo: true }).where(eq(organizations.finessEt, F(2)));
    await refreshPartnerProximity(db);
    expect((await row(F(1))).nearbyPartnersCount).toBe(14);
  });
});
