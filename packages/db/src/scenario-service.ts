import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { anthropicConfigSchema, type ConditionNode, type ListDefinition, type ScenarioInput, type ScenarioMode } from '@pg/shared';
import type { Db } from './index.js';
import { refreshList } from './lists-service.js';
import { preparePushBatch } from './push-service.js';
import { requestEnrichment } from './enrichment-service.js';
import { connectors, listMemberships, lists, scenarioEvents, scenarios, scores } from './schema.js';

/**
 * Scenario engine (ADR 0009). NEVER pushes to lemlist: the most it does is prepare a batch « à valider »
 * (semi_auto), which a human approves on the Envois screen like any other batch (CLAUDE.md §0.5, §9.3).
 */

const DAY = 86_400_000;

/** A scenario's list: its condition, blacklisted accounts excluded, reachable decision maker required. */
export const scenarioListDefinition = (condition: ConditionNode): ListDefinition => ({ condition, excludeSuppressed: true, requireContact: true, sort: 'total', limit: null });

export async function createScenario(db: Db, input: ScenarioInput, userId: string | null): Promise<string> {
  return db.transaction(async (tx) => {
    const [list] = await tx
      .insert(lists)
      .values({ name: `Scénario · ${input.name}`, description: `Liste alimentée par le scénario « ${input.name} ».`, definition: scenarioListDefinition(input.condition), refresh: 'every_run', ownerId: userId, lemlistCampaignId: input.lemlistCampaignId })
      .returning({ id: lists.id });
    const [row] = await tx
      .insert(scenarios)
      .values({ ...input, listId: list!.id, createdBy: userId })
      .returning({ id: scenarios.id });
    return row!.id;
  });
}

export async function updateScenario(db: Db, id: string, input: ScenarioInput): Promise<void> {
  const [sc] = await db.select({ listId: scenarios.listId }).from(scenarios).where(eq(scenarios.id, id));
  if (!sc) throw new Error('Scénario introuvable');
  await db.transaction(async (tx) => {
    await tx.update(scenarios).set({ ...input }).where(eq(scenarios.id, id));
    await tx.update(lists).set({ name: `Scénario · ${input.name}`, definition: scenarioListDefinition(input.condition), lemlistCampaignId: input.lemlistCampaignId }).where(eq(lists.id, sc.listId));
  });
}

export async function deleteScenario(db: Db, id: string): Promise<void> {
  const [sc] = await db.select({ listId: scenarios.listId }).from(scenarios).where(eq(scenarios.id, id));
  if (!sc) return;
  const now = new Date();
  await db.update(scenarios).set({ deletedAt: now, enabled: false }).where(eq(scenarios.id, id));
  await db.update(lists).set({ deletedAt: now }).where(eq(lists.id, sc.listId));
}

export interface ScenarioRunSummary {
  matched: number;
  handled: number;
  skippedCap: number;
  batchId: string | null;
  mode: ScenarioMode;
}

const REAL_ACTIONS = ['added', 'batch_prepared'] as const; // auto_pushed / sent_to_review follow a batch_prepared

export async function runScenario(db: Db, scenarioId: string, opts: { dryRun: boolean; now?: Date }): Promise<ScenarioRunSummary> {
  const now = opts.now ?? new Date();
  const [sc] = await db.select().from(scenarios).where(and(eq(scenarios.id, scenarioId), isNull(scenarios.deletedAt)));
  if (!sc) throw new Error('Scénario introuvable');
  const mode = sc.mode;
  await refreshList(db, sc.listId);
  const members = await db
    .select({ orgId: listMemberships.organizationId, contactId: listMemberships.contactId })
    .from(listMemberships)
    .leftJoin(scores, eq(scores.organizationId, listMemberships.organizationId))
    .where(and(eq(listMemberships.listId, sc.listId), isNull(listMemberships.exitedAt)))
    .orderBy(sql`${scores.total} desc nulls last`);

  // Shadow runs only remember shadow events (switching to a real mode starts fresh), and vice versa.
  const actions = mode === 'shadow' ? (['would_handle'] as const) : REAL_ACTIONS;
  const recent = await db
    .select({ orgId: scenarioEvents.organizationId, at: scenarioEvents.createdAt })
    .from(scenarioEvents)
    .where(and(eq(scenarioEvents.scenarioId, sc.id), inArray(scenarioEvents.action, [...actions]), gte(scenarioEvents.createdAt, new Date(now.getTime() - sc.cooldownDays * DAY))));
  const cooling = new Set(recent.map((r) => r.orgId));
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const handledToday = recent.filter((r) => r.at >= startOfDay).length;

  const fresh = members.filter((m) => !cooling.has(m.orgId));
  const capacity = Math.max(0, sc.dailyCap - handledToday);
  const handle = fresh.slice(0, capacity);
  const summary: ScenarioRunSummary = { matched: members.length, handled: handle.length, skippedCap: fresh.length - handle.length, batchId: null, mode };

  if (handle.length) {
    if (mode === 'semi_auto' || mode === 'auto') {
      if (!sc.lemlistCampaignId) throw new Error('Campagne lemlist manquante');
      // Auto: the batch is approved and pushed later by `processAutoBatches`, only under the triple lock (ADR 0011).
      const batch = await preparePushBatch(db, { listId: sc.listId, orgIds: handle.map((h) => h.orgId), lemlistCampaignId: sc.lemlistCampaignId, createdBy: sc.createdBy, dryRun: opts.dryRun, scenarioId: sc.id });
      summary.batchId = batch.id;
      await db.insert(scenarioEvents).values(handle.map((h) => ({ scenarioId: sc.id, organizationId: h.orgId, contactId: h.contactId, mode, action: 'batch_prepared' as const, batchId: batch.id, createdAt: now })));
    } else {
      await db.insert(scenarioEvents).values(
        handle.map((h) => ({ scenarioId: sc.id, organizationId: h.orgId, contactId: h.contactId, mode, action: mode === 'shadow' ? ('would_handle' as const) : ('added' as const), detail: mode === 'shadow' ? 'Aurait été traité (mode fantôme)' : null, createdAt: now })),
      );
    }
  }
  // Enrichment (ADR 0010): queued for the worker, within the monthly budget; the accroche then updates the batch « à valider ».
  if (sc.enrich && mode !== 'shadow' && handle.length) {
    const [cl] = await db.select({ config: connectors.config }).from(connectors).where(eq(connectors.key, 'anthropic'));
    const { cacheDays } = anthropicConfigSchema.parse(cl?.config ?? {});
    for (const h of handle) await requestEnrichment(db, h.orgId, { trigger: 'scenario', scenarioId: sc.id, cacheDays });
  }
  await db.update(scenarios).set({ lastRunAt: now, lastRunSummary: summary }).where(eq(scenarios.id, sc.id));
  return summary;
}

/**
 * Runs every enabled scenario. A transaction-scoped advisory lock prevents two syncs finishing at the same time
 * from preparing duplicate batches.
 */
export async function runEnabledScenarios(db: Db, opts: { dryRun: boolean; now?: Date }): Promise<Array<{ id: string; summary?: ScenarioRunSummary; error?: string }>> {
  return db.transaction(async (tx) => {
    const [lock] = (await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext('pg_scenarios')) as ok`)).rows as Array<{ ok: boolean }>;
    if (!lock?.ok) return [];
    const txDb = tx as unknown as Db; // same query API; nested transactions become savepoints
    const rows = await txDb.select({ id: scenarios.id }).from(scenarios).where(and(eq(scenarios.enabled, true), isNull(scenarios.deletedAt))).orderBy(desc(scenarios.createdAt));
    const out: Array<{ id: string; summary?: ScenarioRunSummary; error?: string }> = [];
    for (const r of rows) {
      try {
        // Savepoint per scenario: one failing scenario does not abort the others.
        out.push({ id: r.id, summary: await txDb.transaction((sp) => runScenario(sp as unknown as Db, r.id, opts)) });
      } catch (e) {
        out.push({ id: r.id, error: (e as Error).message });
      }
    }
    return out;
  });
}
