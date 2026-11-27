import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { scenarioInputSchema } from '@pg/shared';
import {
  applySyncOutput, contacts, createDb, createScenario, deleteScenario, listMemberships, lists, organizations, pushBatches, pushItems, runScenario,
  scenarioEvents, scenarios, signals, suppressionEntries, updateScenario, type Db,
} from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_scn_${STAMP}`;
const TYPE = `test_scn_${STAMP}`; // fictitious signal type, only these test pharmacies have it
const F = (n: number) => `S${STAMP}${String(n).padStart(2, '0')}`;
const org = (finessEt: string): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE SCENARIO ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '69001', city: 'LYON', inseeCode: '69381', department: '69', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620',
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });
const input = (over: Record<string, unknown> = {}) =>
  scenarioInputSchema.parse({
    name: `Test ${STAMP}`,
    condition: { kind: 'group', id: 'g', op: 'and', children: [{ kind: 'rule', id: 'r', field: 'signal', operator: 'within_days', value: { type: TYPE, days: 30 } }] },
    mode: 'shadow', dailyCap: 2, cooldownDays: 90, enabled: true, ...over,
  });

describe.skipIf(!hasDb)('scenario engine (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const finess = [F(1), F(2), F(3), F(4)];
  let orgIds: string[] = [];
  let scenarioId = '';
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await applySyncOutput(db, SRC, out({ organizations: finess.map(org) }));
    const rows = await db.select({ id: organizations.id, f: organizations.finessEt }).from(organizations).where(inArray(organizations.finessEt, finess));
    orgIds = rows.sort((a, b) => a.f!.localeCompare(b.f!)).map((r) => r.id);
    await db.insert(contacts).values(orgIds.map((id, i) => ({ organizationId: id, firstName: 'T', lastName: `${i}`, role: 'titulaire' as const, email: `t${i}-${STAMP}@pharma.test`, emailStatus: 'valid' as const, isDecisionMaker: true })));
    await db.insert(signals).values(orgIds.map((id, i) => ({ organizationId: id, signalTypeKey: TYPE, occurredAt: new Date(), source: SRC, evidence: { excerpt: 'test' }, dedupKey: `${SRC}:${i}` })));
    // The 4th pharmacy is in the simulator sequence: hard-blocked, never handled.
    await db.insert(suppressionEntries).values({ listKey: 'sequence_simulateur', organizationId: orgIds[3]!, reason: 'test', source: SRC, expiresAt: new Date(Date.now() + 86_400_000) });
  });
  afterAll(async () => {
    const sc = scenarioId ? (await db.select().from(scenarios).where(eq(scenarios.id, scenarioId)))[0] : undefined;
    if (sc) {
      const batches = (await db.select({ id: pushBatches.id }).from(pushBatches).where(eq(pushBatches.listId, sc.listId))).map((b) => b.id);
      await db.delete(scenarioEvents).where(eq(scenarioEvents.scenarioId, sc.id));
      if (batches.length) {
        await db.delete(pushItems).where(inArray(pushItems.batchId, batches));
        await db.delete(pushBatches).where(inArray(pushBatches.id, batches));
      }
      await db.delete(scenarios).where(eq(scenarios.id, sc.id));
      await db.delete(listMemberships).where(eq(listMemberships.listId, sc.listId));
      await db.delete(lists).where(eq(lists.id, sc.listId));
    }
    await db.delete(signals).where(inArray(signals.organizationId, orgIds));
    await db.delete(suppressionEntries).where(inArray(suppressionEntries.organizationId, orgIds));
    await db.delete(contacts).where(inArray(contacts.organizationId, orgIds));
    await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${orgIds.join("','")}')`)}`);
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
    await pool.end();
  });

  it('requires a campaign in semi-auto mode', () => {
    expect(scenarioInputSchema.safeParse({ ...input(), mode: 'semi_auto', lemlistCampaignId: null }).success).toBe(false);
  });

  it('shadow mode only records what it would do, within the daily cap, and excludes hard blocks', async () => {
    scenarioId = await createScenario(db, input(), null);
    const r1 = await runScenario(db, scenarioId, { dryRun: true });
    expect(r1).toMatchObject({ matched: 3, handled: 2, skippedCap: 1, batchId: null, mode: 'shadow' });
    const ev = await db.select().from(scenarioEvents).where(eq(scenarioEvents.scenarioId, scenarioId));
    expect(ev.every((e) => e.action === 'would_handle')).toBe(true);
    expect(ev.map((e) => e.organizationId)).not.toContain(orgIds[3]);
    expect(await db.select().from(pushBatches).where(eq(pushBatches.listId, (await db.select().from(scenarios).where(eq(scenarios.id, scenarioId)))[0]!.listId))).toHaveLength(0);
    const r2 = await runScenario(db, scenarioId, { dryRun: true });
    expect(r2.handled).toBe(0); // cap reached today
  });

  it('semi-auto prepares ONE batch « à valider » (never pushed), then respects the cooldown', async () => {
    await updateScenario(db, scenarioId, input({ mode: 'semi_auto', lemlistCampaignId: 'cam_mock_generic', dailyCap: 10 }));
    const r = await runScenario(db, scenarioId, { dryRun: true });
    expect(r.handled).toBe(3); // shadow events do not count as real handling
    expect(r.batchId).toBeTruthy();
    const [batch] = await db.select().from(pushBatches).where(eq(pushBatches.id, r.batchId!));
    expect(batch?.status).toBe('pending_review');
    expect(batch?.approvedAt).toBeNull();
    expect(await db.select().from(pushItems).where(eq(pushItems.batchId, r.batchId!))).toHaveLength(3);
    const again = await runScenario(db, scenarioId, { dryRun: true });
    expect(again).toMatchObject({ handled: 0, batchId: null });
  });

  it('soft-deletes the scenario and its list', async () => {
    await deleteScenario(db, scenarioId);
    const [sc] = await db.select().from(scenarios).where(eq(scenarios.id, scenarioId));
    expect(sc?.deletedAt).toBeTruthy();
    await expect(runScenario(db, scenarioId, { dryRun: true })).rejects.toThrow();
  });
});
