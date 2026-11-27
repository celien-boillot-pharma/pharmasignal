import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { validateVariables, type EnrichmentFact, type LemlistVariables } from '@pg/shared';
import type { Db } from './index.js';
import { latestEnrichments } from './enrichment-service.js';
import { executePush } from './push-service.js';
import { connectorContext } from './sync-service.js';
import { auditLog, connectors, contacts, pushBatches, pushItems, scenarioEvents, scenarios, systemState } from './schema.js';

/**
 * « Auto » scenarios (ADR 0011). A batch prepared by an Auto scenario is approved and pushed WITHOUT per-batch human
 * review only if all three locks are open:
 *   1. server variable AUTO_PUSH_ENABLED=true (set by whoever runs the server);
 *   2. global switch « Envois automatiques » on (Administration, Admin only, audited);
 *   3. the scenario is in mode Auto (only an Admin can set it) and enabled.
 * Otherwise the batch simply waits « à valider » like a semi-auto one. Every check of a human push still applies
 * (executePush: LEMLIST_DRY_RUN, last-minute blacklists by org and email, daily cap per campaign, duplicates).
 * Rows that fail a check (validation error; enrichment required but missing) are moved to a separate batch « à valider ».
 */

const AUTOMATION_KEY = 'automation';
const ENRICH_WAIT_MS = 2 * 3600_000; // after 2 h, rows still not enriched go to human review
const FAILURE_RATIO_PAUSE = 0.2;

export interface AutomationState {
  envEnabled: boolean;
  globalEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export async function automationState(db: Db, env: Record<string, string | undefined> = process.env): Promise<AutomationState> {
  const [row] = await db.select().from(systemState).where(eq(systemState.key, AUTOMATION_KEY));
  const v = (row?.value ?? {}) as { enabled?: boolean; by?: string };
  return { envEnabled: env.AUTO_PUSH_ENABLED === 'true', globalEnabled: !!v.enabled, updatedAt: row?.updatedAt.toISOString() ?? null, updatedBy: v.by ?? null };
}

export async function setAutomationEnabled(db: Db, enabled: boolean, by: string): Promise<void> {
  await db
    .insert(systemState)
    .values({ key: AUTOMATION_KEY, value: { enabled, by } })
    .onConflictDoUpdate({ target: systemState.key, set: { value: { enabled, by }, updatedAt: new Date() } });
}

export interface AutoRunReport {
  batchId: string;
  scenarioId: string;
  outcome: 'waiting_locks' | 'waiting_enrichment' | 'pushed' | 'nothing_left' | 'error';
  pushed?: number;
  sentToReview?: number;
  message?: string;
}

export async function processAutoBatches(db: Db, opts: { masterKey: string; env?: Record<string, string | undefined>; now?: Date }): Promise<AutoRunReport[]> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const candidates = await db
    .select({ b: pushBatches, s: scenarios })
    .from(pushBatches)
    .innerJoin(scenarios, eq(scenarios.id, pushBatches.scenarioId))
    .where(and(eq(pushBatches.status, 'pending_review'), eq(scenarios.mode, 'auto'), eq(scenarios.enabled, true), isNull(scenarios.deletedAt)));
  if (!candidates.length) return [];
  const locks = await automationState(db, env);
  const reports: AutoRunReport[] = [];
  for (const { b, s } of candidates) {
    if (!locks.envEnabled || !locks.globalEnabled) {
      reports.push({ batchId: b.id, scenarioId: s.id, outcome: 'waiting_locks', message: 'Envois automatiques désactivés : le lot attend une validation humaine.' });
      continue;
    }
    try {
      reports.push(await approveAndPush(db, b, s, { masterKey: opts.masterKey, env, now }));
    } catch (e) {
      reports.push({ batchId: b.id, scenarioId: s.id, outcome: 'error', message: (e as Error).message });
    }
  }
  return reports;
}

async function approveAndPush(
  db: Db,
  b: typeof pushBatches.$inferSelect,
  s: typeof scenarios.$inferSelect,
  opts: { masterKey: string; env: Record<string, string | undefined>; now: Date },
): Promise<AutoRunReport> {
  const items = await db
    .select({ id: pushItems.id, variables: pushItems.variables, excluded: pushItems.excluded, emailStatus: contacts.emailStatus, orgId: contacts.organizationId, contactId: pushItems.contactId })
    .from(pushItems)
    .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
    .where(eq(pushItems.batchId, b.id));
  const included = items.filter((i) => !i.excluded);
  const enrich = s.enrich ? await latestEnrichments(db, [...new Set(included.map((i) => i.orgId))]) : new Map();

  // With enrichment on, wait (max 2 h) for the accroche of every row.
  if (s.enrich && opts.now.getTime() - b.createdAt.getTime() < ENRICH_WAIT_MS) {
    const waiting = included.some((i) => ['queued', 'running'].includes(enrich.get(i.orgId)?.status ?? ''));
    if (waiting) return { batchId: b.id, scenarioId: s.id, outcome: 'waiting_enrichment' };
  }

  // Same automatic checks as the human review screen; anything doubtful goes to a human.
  const toReview: Array<{ id: string; reason: string; orgId: string; contactId: string | null }> = [];
  for (const it of included) {
    const e = enrich.get(it.orgId);
    const facts = ((e?.facts ?? []) as EnrichmentFact[]).filter((f) => f.kept);
    const v = it.variables as LemlistVariables;
    const errors = validateVariables(v, `${v.signalEvidence ?? ''} ${facts.map((f) => f.text).join(' ')}`, it.emailStatus).filter((x) => x.severity === 'error');
    if (errors.length) toReview.push({ id: it.id, reason: errors.map((x) => `${x.field} : ${x.message}`).join(' ; '), orgId: it.orgId, contactId: it.contactId });
    else if (s.enrich && !e?.hook) toReview.push({ id: it.id, reason: 'Accroche enrichie indisponible', orgId: it.orgId, contactId: it.contactId });
  }
  let reviewBatchId: string | null = null;
  if (toReview.length) {
    const [rb] = await db
      .insert(pushBatches)
      .values({ listId: b.listId, lemlistCampaignId: b.lemlistCampaignId, status: 'pending_review', createdBy: b.createdBy, dryRun: b.dryRun, itemCount: toReview.length })
      .returning({ id: pushBatches.id });
    reviewBatchId = rb!.id;
    await db.update(pushItems).set({ batchId: reviewBatchId }).where(inArray(pushItems.id, toReview.map((r) => r.id)));
    await db.insert(scenarioEvents).values(toReview.map((r) => ({ scenarioId: s.id, organizationId: r.orgId, contactId: r.contactId, mode: 'auto' as const, action: 'sent_to_review' as const, batchId: reviewBatchId, detail: r.reason.slice(0, 300) })));
  }
  const left = included.length - toReview.length;
  await db.update(pushBatches).set({ itemCount: items.length - toReview.length }).where(eq(pushBatches.id, b.id));
  if (left === 0) {
    await db.update(pushBatches).set({ status: 'cancelled' }).where(eq(pushBatches.id, b.id));
    return { batchId: b.id, scenarioId: s.id, outcome: 'nothing_left', sentToReview: toReview.length };
  }

  await db.update(pushBatches).set({ status: 'approved', approvedAt: opts.now, approvedBy: null, autoApproved: true }).where(and(eq(pushBatches.id, b.id), eq(pushBatches.status, 'pending_review')));
  await db.insert(auditLog).values({ actorId: null, action: 'push.auto_approve', entity: 'push_batch', entityId: b.id, before: null, after: { scenarioId: s.id, scenario: s.name, included: left, sentToReview: toReview.length, reviewBatchId } });

  const lemlistApiKey = async () => {
    const [row] = await db.select({ ok: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'lemlist'));
    if (!row?.ok) return null;
    return (await connectorContext(db, 'lemlist', opts.masterKey)).secrets.apiKey ?? null;
  };
  const r = await executePush(db, b.id, { dryRunEnv: opts.env.LEMLIST_DRY_RUN, lemlistApiKey });
  await db.insert(auditLog).values({ actorId: null, action: 'push.auto_execute', entity: 'push_batch', entityId: b.id, before: null, after: { scenarioId: s.id, ...r } });
  const pushedIds = (await db.select({ orgId: contacts.organizationId, contactId: pushItems.contactId }).from(pushItems).innerJoin(contacts, eq(contacts.id, pushItems.contactId)).where(and(eq(pushItems.batchId, b.id), eq(pushItems.status, 'pushed'))));
  if (pushedIds.length) await db.insert(scenarioEvents).values(pushedIds.map((p) => ({ scenarioId: s.id, organizationId: p.orgId, contactId: p.contactId, mode: 'auto' as const, action: 'auto_pushed' as const, batchId: b.id, detail: r.dryRun ? 'Envoi simulé (LEMLIST_DRY_RUN)' : 'Poussé dans lemlist' })));

  // Circuit breaker: too many failures → the scenario pauses itself and says so.
  if (r.failed >= 3 && r.failed / Math.max(1, r.pushed + r.failed) > FAILURE_RATIO_PAUSE) {
    await db.update(scenarios).set({ enabled: false }).where(eq(scenarios.id, s.id));
    await db.insert(auditLog).values({ actorId: null, action: 'scenario.auto_paused', entity: 'scenario', entityId: s.id, before: null, after: { reason: 'Trop d’échecs d’envoi', failed: r.failed, pushed: r.pushed } });
  }
  return { batchId: b.id, scenarioId: s.id, outcome: 'pushed', pushed: r.pushed, sentToReview: toReview.length, message: r.dryRun ? 'simulation' : undefined };
}

/** Number of batches approved automatically today (dashboard / scenarios screen). */
export async function autoBatchesToday(db: Db): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pushBatches).where(and(eq(pushBatches.autoApproved, true), sql`${pushBatches.approvedAt} >= current_date`));
  return r?.n ?? 0;
}
