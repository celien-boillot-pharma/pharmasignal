import { inArray, like, or, sql } from 'drizzle-orm';
import type { Db } from './index.js';
import { listMemberships, lists, pushBatches, pushItems, scenarioEvents, scenarios } from './schema.js';

/**
 * Removes what automated tests create in the local dev database (lists, scenarios, batches), so the demo stays clean.
 * Only rows whose name starts with a test prefix (`Test t…`, `Sc t…`, `Auto t…`) are touched. Test users cannot be
 * deleted (the audit log references them): they are deactivated and hidden by default in Administration.
 */
export async function purgeTestArtifacts(db: Db, runTag = 't'): Promise<{ lists: number; scenarios: number; batches: number }> {
  const pat = (p: string) => `${p} ${runTag}%`;
  const scen = await db
    .select({ id: scenarios.id, listId: scenarios.listId })
    .from(scenarios)
    .where(or(like(scenarios.name, pat('Sc')), like(scenarios.name, pat('Auto')), like(scenarios.name, pat('Test'))));
  const listRows = await db
    .select({ id: lists.id })
    .from(lists)
    .where(or(like(lists.name, pat('Test')), like(lists.name, `Scénario · Sc ${runTag}%`), like(lists.name, `Scénario · Auto ${runTag}%`)));
  const listIds = [...new Set([...listRows.map((l) => l.id), ...scen.map((s) => s.listId)])];
  const scenIds = scen.map((s) => s.id);
  const batchIds = (
    await db
      .select({ id: pushBatches.id })
      .from(pushBatches)
      .where(or(listIds.length ? inArray(pushBatches.listId, listIds) : sql`false`, scenIds.length ? inArray(pushBatches.scenarioId, scenIds) : sql`false`))
  ).map((b) => b.id);
  await db.transaction(async (tx) => {
    if (scenIds.length) await tx.delete(scenarioEvents).where(inArray(scenarioEvents.scenarioId, scenIds));
    if (batchIds.length) {
      await tx.delete(pushItems).where(inArray(pushItems.batchId, batchIds));
      await tx.execute(sql`update enrichments set scenario_id = null where scenario_id in ${scenIds.length ? sql`(${sql.join(scenIds.map((i) => sql`${i}`), sql`, `)})` : sql`(null)`}`);
      await tx.delete(pushBatches).where(inArray(pushBatches.id, batchIds));
    }
    if (scenIds.length) await tx.delete(scenarios).where(inArray(scenarios.id, scenIds));
    if (listIds.length) {
      await tx.delete(listMemberships).where(inArray(listMemberships.listId, listIds));
      await tx.delete(lists).where(inArray(lists.id, listIds));
    }
  });
  return { lists: listIds.length, scenarios: scenIds.length, batches: batchIds.length };
}
