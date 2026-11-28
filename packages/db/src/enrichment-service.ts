import { createHash } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { anthropicClient, researchPharmacy, writeHook, type EnrichTarget, type LlmUsage } from '@pg/connectors';
import { anthropicConfigSchema, networkSentence, type AnthropicConfig, type EnrichmentFact } from '@pg/shared';
import type { Db } from './index.js';
import { targetContacts } from './lists-service.js';
import { getActiveConfig } from './scoring-service.js';
import { connectorContext } from './sync-service.js';
import { connectors, contacts, enrichments, llmCalls, organizations, pushBatches, pushItems, scores, signals } from './schema.js';

/**
 * Enrichment orchestration (ADR 0010): queue (table `enrichments`, claimed by the worker), monthly budget,
 * cost journal (`llm_calls`), cache per pharmacy, and application of the accroche to batches still « à valider ».
 */

const DAY = 86_400_000;
const EST_COST_USD = 0.05; // refuse to start a run that could cross the budget

export interface ClaudeSettings {
  apiKey: string | null;
  cfg: AnthropicConfig;
  enabled: boolean;
}

export async function claudeSettings(db: Db, masterKey: string): Promise<ClaudeSettings> {
  const [row] = await db.select({ enabled: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'anthropic'));
  if (!row) return { apiKey: null, cfg: anthropicConfigSchema.parse({}), enabled: false };
  const ctx = await connectorContext(db, 'anthropic', masterKey);
  return { apiKey: ctx.secrets.apiKey ?? null, cfg: anthropicConfigSchema.parse(ctx.config), enabled: !!row.enabled && !!ctx.secrets.apiKey };
}

export async function monthSpendUsd(db: Db, now = new Date()): Promise<number> {
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const [r] = await db.select({ usd: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)::float` }).from(llmCalls).where(and(gte(llmCalls.createdAt, start), sql`${llmCalls.purpose} like 'enrich_%'`));
  return r?.usd ?? 0;
}

/** Queues an enrichment, unless a recent one exists (cache) or one is already pending. Returns the row to show. */
export async function requestEnrichment(
  db: Db,
  organizationId: string,
  opts: { trigger: 'manual' | 'scenario'; userId?: string | null; scenarioId?: string | null; force?: boolean; cacheDays: number },
): Promise<{ id: string; reused: boolean }> {
  const [last] = await db.select().from(enrichments).where(eq(enrichments.organizationId, organizationId)).orderBy(desc(enrichments.createdAt)).limit(1);
  if (last && (last.status === 'queued' || last.status === 'running')) return { id: last.id, reused: true };
  if (!opts.force && last?.status === 'done' && last.finishedAt && Date.now() - last.finishedAt.getTime() < opts.cacheDays * DAY) return { id: last.id, reused: true };
  const [row] = await db
    .insert(enrichments)
    .values({ organizationId, trigger: opts.trigger, requestedBy: opts.userId ?? null, scenarioId: opts.scenarioId ?? null })
    .returning({ id: enrichments.id });
  return { id: row!.id, reused: false };
}

/** Atomically claims queued rows for the worker (also re-queues runs stuck for 15 min after a crash). */
export async function claimEnrichments(db: Db, limit = 3): Promise<string[]> {
  await db.update(enrichments).set({ status: 'queued' }).where(and(eq(enrichments.status, 'running'), lt(enrichments.startedAt, new Date(Date.now() - 15 * 60_000))));
  const r = await db.execute(sql`update ${enrichments} set status = 'running', started_at = now()
    where id in (select id from ${enrichments} where status = 'queued' order by created_at limit ${limit} for update skip locked)
    returning id`);
  return (r.rows as Array<{ id: string }>).map((x) => x.id);
}

async function loadTarget(db: Db, organizationId: string): Promise<{ target: EnrichTarget; contactId: string | null }> {
  const [o] = await db.select({ o: organizations, s: scores }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(eq(organizations.id, organizationId));
  if (!o) throw new Error('Officine introuvable');
  const c = (await targetContacts(db, [organizationId])).get(organizationId) ?? null;
  let signal: EnrichTarget['signal'] = null;
  if (o.s?.topSignalKey) {
    const config = await getActiveConfig(db);
    const [ev] = await db
      .select({ excerpt: sql<string | null>`${signals.evidence}->>'excerpt'` })
      .from(signals)
      .where(and(eq(signals.organizationId, organizationId), eq(signals.signalTypeKey, o.s.topSignalKey)))
      .orderBy(desc(signals.occurredAt))
      .limit(1);
    signal = { label: config.signalTypes.find((t) => t.key === o.s!.topSignalKey)?.label ?? o.s.topSignalKey, excerpt: ev?.excerpt ?? null };
  }
  return {
    contactId: c?.id ?? null,
    target: {
      name: o.o.name,
      city: o.o.city,
      postalCode: o.o.postalCode,
      address: o.o.addressLine,
      groupement: o.o.groupement,
      website: o.o.website,
      titulaire: c ? { firstName: c.firstName, lastName: c.lastName } : null,
      signal,
      network: networkSentence(o.o) || null,
    },
  };
}

async function logUsage(db: Db, entityId: string, usage: LlmUsage[]): Promise<number> {
  if (!usage.length) return 0;
  await db.insert(llmCalls).values(
    usage.map((u) => ({
      model: u.model,
      purpose: u.purpose,
      entityId,
      promptHash: createHash('sha256').update(`${entityId}:${u.purpose}`).digest('hex').slice(0, 32),
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens, // web searches are included in costUsd
      costUsd: u.costUsd,
      status: 'ok',
    })),
  );
  return usage.reduce((n, u) => n + u.costUsd, 0);
}

/** Replaces icebreaker/accroche in batches still « à valider » for this pharmacy's contacts (never after approval). */
export async function applyHookToPendingItems(db: Db, organizationId: string, hook: { icebreaker: string; accroche: string }): Promise<number> {
  const rows = await db
    .select({ id: pushItems.id, variables: pushItems.variables })
    .from(pushItems)
    .innerJoin(pushBatches, eq(pushBatches.id, pushItems.batchId))
    .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
    .where(and(eq(pushBatches.status, 'pending_review'), eq(contacts.organizationId, organizationId)));
  for (const r of rows) {
    await db.update(pushItems).set({ variables: { ...(r.variables as Record<string, string>), icebreaker: hook.icebreaker, accroche: hook.accroche } }).where(eq(pushItems.id, r.id));
  }
  return rows.length;
}

export async function runEnrichment(db: Db, enrichmentId: string, opts: { masterKey: string; fetch?: typeof fetch; now?: Date }): Promise<{ status: string; costUsd: number }> {
  const [e] = await db.select().from(enrichments).where(eq(enrichments.id, enrichmentId));
  if (!e) throw new Error('Enrichissement introuvable');
  const finish = async (patch: Partial<typeof enrichments.$inferInsert>) => {
    await db.update(enrichments).set({ finishedAt: new Date(), ...patch }).where(eq(enrichments.id, enrichmentId));
  };
  const settings = await claudeSettings(db, opts.masterKey);
  if (!settings.enabled || !settings.apiKey) {
    await finish({ status: 'failed', error: 'Claude n’est pas configuré : ajoutez la clé API dans Connecteurs → Claude et testez la connexion.' });
    return { status: 'failed', costUsd: 0 };
  }
  const spentEur = (await monthSpendUsd(db, opts.now)) * settings.cfg.eurPerUsd;
  if (spentEur + EST_COST_USD * settings.cfg.eurPerUsd > settings.cfg.monthlyBudgetEur) {
    await finish({ status: 'skipped_budget', error: `Budget mensuel atteint (${spentEur.toFixed(2)} € / ${settings.cfg.monthlyBudgetEur} €).` });
    return { status: 'skipped_budget', costUsd: 0 };
  }
  await db.update(enrichments).set({ status: 'running', startedAt: e.startedAt ?? new Date() }).where(eq(enrichments.id, enrichmentId));
  let cost = 0;
  try {
    const { target, contactId } = await loadTarget(db, e.organizationId);
    const client = anthropicClient(settings.apiKey, opts.fetch);
    const research = await researchPharmacy(client, target, settings.cfg);
    cost += await logUsage(db, enrichmentId, research.usage);
    let hook: { icebreaker: string; accroche: string } | null = null;
    const kept = research.facts.filter((f) => f.kept);
    if (kept.length) {
      const w = await writeHook(client, { target, facts: kept }, settings.cfg);
      cost += await logUsage(db, enrichmentId, [w.usage]);
      hook = { icebreaker: w.icebreaker, accroche: w.accroche };
    }
    if (research.website && !target.website) await db.update(organizations).set({ website: research.website }).where(and(eq(organizations.id, e.organizationId), isNull(organizations.website)));
    await finish({
      status: 'done',
      contactId,
      facts: research.facts,
      website: research.website,
      droppedUnsourced: research.droppedUnsourced,
      hook: hook ? { ...hook, model: settings.cfg.writingModel, generatedAt: new Date().toISOString() } : null,
      costUsd: cost,
      error: research.facts.length ? null : 'Aucun fait public fiable trouvé : l’accroche reste celle du modèle de base.',
    });
    if (hook) await applyHookToPendingItems(db, e.organizationId, hook);
    return { status: 'done', costUsd: cost };
  } catch (err) {
    await finish({ status: 'failed', error: (err as Error).message.slice(0, 500), costUsd: cost });
    return { status: 'failed', costUsd: cost };
  }
}

/** Re-writes the accroche from the facts the user kept (synchronous, one writing call). */
export async function regenerateHook(db: Db, enrichmentId: string, opts: { masterKey: string; fetch?: typeof fetch }) {
  const [e] = await db.select().from(enrichments).where(eq(enrichments.id, enrichmentId));
  if (!e || e.status !== 'done') throw new Error('Enrichissement non terminé.');
  const settings = await claudeSettings(db, opts.masterKey);
  if (!settings.enabled || !settings.apiKey) throw new Error('Claude n’est pas configuré.');
  if ((await monthSpendUsd(db)) * settings.cfg.eurPerUsd >= settings.cfg.monthlyBudgetEur) throw new Error('Budget mensuel atteint.');
  const kept = (e.facts as EnrichmentFact[]).filter((f) => f.kept);
  if (!kept.length) throw new Error('Gardez au moins un fait pour rédiger une accroche.');
  const { target } = await loadTarget(db, e.organizationId);
  const w = await writeHook(anthropicClient(settings.apiKey, opts.fetch), { target, facts: kept }, settings.cfg);
  const cost = await logUsage(db, enrichmentId, [w.usage]);
  const hook = { icebreaker: w.icebreaker, accroche: w.accroche, model: settings.cfg.writingModel, generatedAt: new Date().toISOString() };
  await db.update(enrichments).set({ hook, costUsd: sql`${enrichments.costUsd} + ${cost}` }).where(eq(enrichments.id, enrichmentId));
  const applied = await applyHookToPendingItems(db, e.organizationId, hook);
  return { hook, applied };
}

export async function setFactKept(db: Db, enrichmentId: string, factId: string, kept: boolean): Promise<EnrichmentFact[]> {
  const [e] = await db.select({ facts: enrichments.facts }).from(enrichments).where(eq(enrichments.id, enrichmentId));
  if (!e) throw new Error('Enrichissement introuvable');
  const facts = (e.facts as EnrichmentFact[]).map((f) => (f.id === factId ? { ...f, kept } : f));
  await db.update(enrichments).set({ facts }).where(eq(enrichments.id, enrichmentId));
  return facts;
}

export async function latestEnrichments(db: Db, organizationIds: string[]) {
  if (!organizationIds.length) return new Map<string, typeof enrichments.$inferSelect>();
  const rows = await db.selectDistinctOn([enrichments.organizationId]).from(enrichments).where(inArray(enrichments.organizationId, organizationIds)).orderBy(enrichments.organizationId, desc(enrichments.createdAt));
  return new Map(rows.map((r) => [r.organizationId, r]));
}
