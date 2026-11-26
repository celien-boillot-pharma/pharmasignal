import { and, eq, inArray, isNull, not, sql } from 'drizzle-orm';
import { rootConditionSchema, type ConditionNode } from '@pg/shared';
import type { Db } from './index.js';
import { activeSuppression, compileCondition } from './dsl-compiler.js';
import { organizations, scores, suppressionEntries, suppressionLists, suppressionRules } from './schema.js';

const inList = (listKey: string) =>
  sql`exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id}
    and ${suppressionEntries.listKey} = ${listKey} and ${activeSuppression})`;

export const ruleWhere = (cond: ConditionNode, listKey: string, action: 'add' | 'remove') =>
  and(isNull(organizations.deletedAt), compileCondition(cond), action === 'add' ? not(inList(listKey)) : inList(listKey));

/** Applies one internal suppression rule. Returns the number of organizations affected. */
export async function runSuppressionRule(db: Db, ruleId: string): Promise<number> {
  const [rule] = await db.select().from(suppressionRules).where(eq(suppressionRules.id, ruleId));
  if (!rule || rule.source !== 'internal') return 0;
  const cond = rootConditionSchema.parse(rule.condition);
  const targets = await db
    .select({ id: organizations.id })
    .from(organizations)
    .leftJoin(scores, eq(scores.organizationId, organizations.id))
    .where(ruleWhere(cond, rule.targetListKey, rule.action));
  const ids = targets.map((t) => t.id);
  if (ids.length && rule.action === 'add') {
    const [list] = await db.select().from(suppressionLists).where(eq(suppressionLists.key, rule.targetListKey));
    const ttl = rule.ttlDays ?? list?.defaultTtlDays ?? null;
    for (let i = 0; i < ids.length; i += 500) {
      await db.insert(suppressionEntries).values(
        ids.slice(i, i + 500).map((organizationId) => ({
          listKey: rule.targetListKey,
          organizationId,
          reason: `Règle « ${rule.name} »`,
          source: 'rule',
          ruleId: rule.id,
          expiresAt: list?.isPermanent || !ttl ? null : new Date(Date.now() + ttl * 86_400_000),
        })),
      );
    }
  } else if (ids.length) {
    await db
      .update(suppressionEntries)
      .set({ removedAt: new Date(), removedReason: `Règle « ${rule.name} »` })
      .where(and(inArray(suppressionEntries.organizationId, ids), eq(suppressionEntries.listKey, rule.targetListKey), isNull(suppressionEntries.removedAt)));
  }
  await db.update(suppressionRules).set({ lastRunAt: new Date() }).where(eq(suppressionRules.id, rule.id));
  return ids.length;
}

export async function runEnabledRules(db: Db): Promise<number> {
  const rules = await db.select({ id: suppressionRules.id }).from(suppressionRules).where(and(eq(suppressionRules.enabled, true), eq(suppressionRules.source, 'internal')));
  let n = 0;
  for (const r of rules) n += await runSuppressionRule(db, r.id);
  return n;
}
