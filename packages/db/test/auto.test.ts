import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { scenarioInputSchema } from '@pg/shared';
import {
  applySyncOutput, auditLog, automationState, contacts, createDb, createScenario, listMemberships, lists, organizations, processAutoBatches, pushBatches, pushItems,
  runScenario, scenarioEvents, scenarios, setAutomationEnabled, signals, suppressionEntries, systemState, type Db,
} from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL && !!process.env.MASTER_KEY;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_auto_${STAMP}`;
const TYPE = `test_auto_${STAMP}`;
const F = (n: number) => `A${STAMP}${String(n).padStart(2, '0')}`;
const org = (f: string): OrgUpsert => ({ finessEt: f, finessEj: null, siret: null, siren: null, name: `PHARMACIE AUTO ${f}`, legalName: null, addressLine: null, postalCode: '69001', city: 'LYON', inseeCode: '69381', department: '69', lat: null, lng: null, phone: null, status: 'active', openedAt: null, closedAt: null, category: '620' });
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('Auto scenarios — triple lock (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  let orgIds: string[] = [];
  let scenarioId = '';
  let listId = '';
  let globalBefore: unknown;
  const masterKey = process.env.MASTER_KEY ?? '';
  beforeAll(async () => {
    ({ db, pool } = createDb());
    [globalBefore] = (await db.select().from(systemState).where(eq(systemState.key, 'automation'))).map((r) => r.value);
    const fin = [F(1), F(2)];
    await applySyncOutput(db, SRC, out({ organizations: fin.map(org) }));
    orgIds = (await db.select({ id: organizations.id, f: organizations.finessEt }).from(organizations).where(inArray(organizations.finessEt, fin))).sort((a, b) => a.f!.localeCompare(b.f!)).map((r) => r.id);
    await db.insert(contacts).values(orgIds.map((id, i) => ({ organizationId: id, firstName: i === 1 ? null : 'Claire', lastName: `T${i}`, role: 'titulaire' as const, email: `auto${i}-${STAMP}@pharma.test`, emailStatus: 'valid' as const, isDecisionMaker: true })));
    await db.insert(signals).values(orgIds.map((id, i) => ({ organizationId: id, signalTypeKey: TYPE, occurredAt: new Date(), source: SRC, evidence: { excerpt: 'test' }, dedupKey: `${SRC}:${i}` })));
    scenarioId = await createScenario(
      db,
      scenarioInputSchema.parse({ name: `Auto ${STAMP}`, condition: { kind: 'group', id: 'g', op: 'and', children: [{ kind: 'rule', id: 'r', field: 'signal', operator: 'within_days', value: { type: TYPE, days: 30 } }] }, mode: 'auto', lemlistCampaignId: `cam_auto_${STAMP}`, dailyCap: 10, enabled: true }),
      null,
    );
    listId = (await db.select().from(scenarios).where(eq(scenarios.id, scenarioId)))[0]!.listId;
  });
  afterAll(async () => {
    const batches = (await db.select({ id: pushBatches.id }).from(pushBatches).where(or(eq(pushBatches.scenarioId, scenarioId), eq(pushBatches.listId, listId)))).map((b) => b.id);
    await db.delete(scenarioEvents).where(eq(scenarioEvents.scenarioId, scenarioId));
    if (batches.length) {
      await db.delete(pushItems).where(inArray(pushItems.batchId, batches));
      await db.delete(auditLog).where(and(like(auditLog.action, 'push.auto_%'), inArray(auditLog.entityId, batches)));
      await db.delete(pushBatches).where(inArray(pushBatches.id, batches));
    }
    await db.delete(scenarios).where(eq(scenarios.id, scenarioId));
    await db.delete(listMemberships).where(eq(listMemberships.listId, listId));
    await db.delete(lists).where(eq(lists.id, listId));
    await db.delete(signals).where(inArray(signals.organizationId, orgIds));
    await db.delete(suppressionEntries).where(inArray(suppressionEntries.organizationId, orgIds));
    await db.delete(contacts).where(inArray(contacts.organizationId, orgIds));
    await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${orgIds.join("','")}')`)}`);
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
    if (globalBefore === undefined) await db.delete(systemState).where(eq(systemState.key, 'automation'));
    else await db.update(systemState).set({ value: globalBefore as Record<string, unknown> }).where(eq(systemState.key, 'automation'));
    await pool.end();
  });

  it('Auto mode needs a campaign and at most 50 per day', () => {
    expect(scenarioInputSchema.safeParse({ name: 'x x', condition: { kind: 'group', id: 'g', op: 'and', children: [] }, mode: 'auto', lemlistCampaignId: 'c', dailyCap: 80 }).success).toBe(false);
  });

  it('waits for a human while any lock is closed, then approves, pushes (simulated) and sends doubtful rows to review', async () => {
    const run = await runScenario(db, scenarioId, { dryRun: true });
    expect(run.batchId).toBeTruthy();
    const [batch] = await db.select().from(pushBatches).where(eq(pushBatches.id, run.batchId!));
    expect(batch?.scenarioId).toBe(scenarioId);

    await setAutomationEnabled(db, false, 'test');
    let r = (await processAutoBatches(db, { masterKey, env: { AUTO_PUSH_ENABLED: 'true', LEMLIST_DRY_RUN: 'true' } })).find((x) => x.batchId === run.batchId);
    expect(r?.outcome).toBe('waiting_locks'); // global switch off
    await setAutomationEnabled(db, true, 'test');
    r = (await processAutoBatches(db, { masterKey, env: { AUTO_PUSH_ENABLED: 'false', LEMLIST_DRY_RUN: 'true' } })).find((x) => x.batchId === run.batchId);
    expect(r?.outcome).toBe('waiting_locks'); // server variable off
    expect((await automationState(db, { AUTO_PUSH_ENABLED: 'false' })).envEnabled).toBe(false);
    expect((await db.select().from(pushBatches).where(eq(pushBatches.id, run.batchId!)))[0]?.status).toBe('pending_review');

    r = (await processAutoBatches(db, { masterKey, env: { AUTO_PUSH_ENABLED: 'true', LEMLIST_DRY_RUN: 'true' } })).find((x) => x.batchId === run.batchId);
    expect(r).toMatchObject({ outcome: 'pushed', pushed: 1, sentToReview: 1, message: 'simulation' });
    const [after] = await db.select().from(pushBatches).where(eq(pushBatches.id, run.batchId!));
    expect(after).toMatchObject({ autoApproved: true, approvedBy: null });
    expect(['pushed', 'partially_failed']).toContain(after?.status);
    // The row without first name (validation error) waits in a separate batch « à valider ».
    const review = await db.select().from(pushBatches).where(and(eq(pushBatches.listId, listId), eq(pushBatches.status, 'pending_review')));
    expect(review).toHaveLength(1);
    expect(review[0]?.scenarioId).toBeNull(); // never auto-approved
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, run.batchId!), like(auditLog.action, 'push.auto_%')));
    expect(audit.map((a) => a.action).sort()).toEqual(['push.auto_approve', 'push.auto_execute']);
    const ev = await db.select().from(scenarioEvents).where(eq(scenarioEvents.scenarioId, scenarioId));
    expect(ev.map((e) => e.action).sort()).toEqual(['auto_pushed', 'batch_prepared', 'batch_prepared', 'sent_to_review']);
  });
});
