import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { pushLeadToLemlist, PushRefused } from '@pg/connectors/push';
import { buildVariables } from '@pg/shared';
import type { Db } from './index.js';
import { activeSuppression } from './dsl-compiler.js';
import { targetContacts } from './lists-service.js';
import { getActiveConfig } from './scoring-service.js';
import { contacts, organizations, pushBatches, pushItems, scores, signals, suppressionEntries } from './schema.js';

/**
 * Prepares a push batch in `pending_review` (never pushes): picks each account's decision maker, builds the
 * lemlist variables, and pre-excludes blacklisted contacts (by organization and by email) or contacts without email.
 * Shared by the « Préparer un envoi » screen and by scenarios (ADR 0009), so both apply exactly the same checks.
 */
export async function preparePushBatch(
  db: Db,
  opts: { listId: string; orgIds: string[]; lemlistCampaignId: string; createdBy: string | null; dryRun: boolean; scenarioId?: string | null },
): Promise<{ id: string; items: number; included: number }> {
  const orgIds = opts.orgIds;
  const config = await getActiveConfig(db);
  const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
  const [orgRows, targets, supp, evidenceRows] = await Promise.all([
    db.select({ o: organizations, s: scores }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(inArray(organizations.id, orgIds)),
    targetContacts(db, orgIds),
    db.select({ orgId: suppressionEntries.organizationId, listKey: suppressionEntries.listKey }).from(suppressionEntries).where(and(inArray(suppressionEntries.organizationId, orgIds), activeSuppression)),
    db
      .selectDistinctOn([signals.organizationId, signals.signalTypeKey], { orgId: signals.organizationId, key: signals.signalTypeKey, excerpt: sql<string | null>`${signals.evidence}->>'excerpt'` })
      .from(signals)
      .where(inArray(signals.organizationId, orgIds))
      .orderBy(signals.organizationId, signals.signalTypeKey, desc(signals.occurredAt)),
  ]);
  // Blacklists by email too (e.g. simulator sequence of an email not yet attached to the pharmacy).
  const targetEmails = [...new Set([...targets.values()].map((c) => c.email?.toLowerCase()).filter(Boolean) as string[])];
  const suppByEmail = targetEmails.length
    ? Map.groupBy(
        await db.select({ email: suppressionEntries.email, listKey: suppressionEntries.listKey }).from(suppressionEntries).where(and(inArray(sql`lower(${suppressionEntries.email})`, targetEmails), activeSuppression)),
        (s) => s.email!.toLowerCase(),
      )
    : new Map<string, Array<{ email: string | null; listKey: string }>>();
  const suppByOrg = Map.groupBy(supp, (s) => s.orgId);
  const evidence = new Map(evidenceRows.map((e) => [`${e.orgId}:${e.key}`, e.excerpt]));

  const items: Array<typeof pushItems.$inferInsert> = [];
  const [batch] = await db
    .insert(pushBatches)
    .values({ listId: opts.listId, lemlistCampaignId: opts.lemlistCampaignId, status: 'pending_review', createdBy: opts.createdBy, dryRun: opts.dryRun, scenarioId: opts.scenarioId ?? null })
    .returning();
  for (const { o, s } of orgRows) {
    const c = targets.get(o.id);
    if (!c) continue; // no decision maker: cannot be pushed (reported in coverage)
    const key = s?.topSignalKey ?? null;
    const variables = buildVariables({
      contact: c,
      organization: o,
      score: { total: s?.total ?? 0, temperature: s?.temperature ?? 'cold' },
      topSignal: key ? { key, label: labels.get(key) ?? key, occurredAt: s?.topSignalAt ?? null, excerpt: evidence.get(`${o.id}:${key}`) ?? null } : null,
    });
    const blockedLists = [...new Set([...(suppByOrg.get(o.id) ?? []), ...((c.email && suppByEmail.get(c.email.toLowerCase())) || [])].map((b) => b.listKey))];
    const blocked = blockedLists.length ? blockedLists : null;
    const noEmail = !c.email || c.emailStatus === 'invalid';
    items.push({
      batchId: batch!.id,
      contactId: c.id,
      variables,
      excluded: !!blocked || noEmail,
      exclusionReason: blocked ? `Blacklist : ${blocked.join(', ')}` : noEmail ? 'Pas d’email valide' : null,
    });
  }
  for (let i = 0; i < items.length; i += 500) await db.insert(pushItems).values(items.slice(i, i + 500));
  await db.update(pushBatches).set({ itemCount: items.length }).where(eq(pushBatches.id, batch!.id));
  return { id: batch!.id, items: items.length, included: items.filter((i) => !i.excluded).length };
}

/** lemlist daily cap per campaign (deliverability). */
export const DAILY_CAP_PER_CAMPAIGN = 150;
/** A real push puts the lead in `en_sequence` right away (the next lemlist sync then takes over). */
const EN_SEQUENCE_AFTER_PUSH_DAYS = 45;

export class PushNotAllowed extends Error {
  constructor(
    public code: 'not_found' | 'not_approved' | 'not_connected',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Executes an APPROVED batch (CLAUDE.md §9.3): shared by the Envois screen and by « Auto » scenarios (ADR 0011),
 * so both go through exactly the same guard rails:
 * - refuses any batch that is not approved (by a human, or by an Auto scenario under its triple lock);
 * - never calls lemlist while LEMLIST_DRY_RUN is not 'false', nor for a batch prepared in simulation;
 * - last-minute blacklist check by organization AND email (§8.3), daily cap per campaign, duplicates, retries.
 */
export async function executePush(db: Db, batchId: string, opts: { dryRunEnv: string | undefined; lemlistApiKey: () => Promise<string | null> }) {
  const [b] = await db.select().from(pushBatches).where(eq(pushBatches.id, batchId));
  if (!b) throw new PushNotAllowed('not_found', 'Envoi introuvable.');
  // `partially_failed` = already approved, retry of deferred / failed items only.
  if (!b.approvedAt || !['approved', 'partially_failed'].includes(b.status)) throw new PushNotAllowed('not_approved', 'Refusé : l’envoi doit être validé.');
  // A batch prepared in simulation stays a simulation, even if the server was switched to real mode since.
  const simulate = opts.dryRunEnv !== 'false' || b.dryRun;
  const apiKey = simulate ? null : await opts.lemlistApiKey();
  if (!simulate && !apiKey) throw new PushNotAllowed('not_connected', 'Mode réel actif mais lemlist n’est pas connecté (clé API + test réussi requis).');

  await db.update(pushBatches).set({ status: 'pushing' }).where(eq(pushBatches.id, b.id));
  const items = await db
    .select({ id: pushItems.id, orgId: contacts.organizationId, email: contacts.email, variables: pushItems.variables })
    .from(pushItems)
    .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
    .where(and(eq(pushItems.batchId, b.id), eq(pushItems.excluded, false), inArray(pushItems.status, ['pending', 'deferred'])));
  const orgIds = items.map((i) => i.orgId).concat(['00000000-0000-0000-0000-000000000000']);
  const emails = items.map((i) => i.email?.toLowerCase()).filter(Boolean).concat(['-']) as string[];
  // Last-minute check (§8.3): blacklists by organization AND by email (opt-outs, bounces, in-sequence).
  const blocked = await db
    .select({ orgId: suppressionEntries.organizationId, email: suppressionEntries.email, listKey: suppressionEntries.listKey })
    .from(suppressionEntries)
    .where(and(sql`(${inArray(suppressionEntries.organizationId, orgIds)} or ${inArray(sql`lower(${suppressionEntries.email})`, emails)})`, activeSuppression));
  const blockedFor = (orgId: string, email: string | null) => blocked.filter((x) => x.orgId === orgId || (email && x.email?.toLowerCase() === email.toLowerCase()));
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const [today] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pushItems)
    .innerJoin(pushBatches, eq(pushBatches.id, pushItems.batchId))
    // Simulated pushes do not consume the real deliverability quota.
    .where(and(eq(pushBatches.lemlistCampaignId, b.lemlistCampaignId), eq(pushItems.status, 'pushed'), gte(pushItems.updatedAt, startOfDay), sql`coalesce((${pushItems.lemlistResponse}->>'dryRun')::boolean, false) = ${simulate}`));
  let remaining = DAILY_CAP_PER_CAMPAIGN - (today?.n ?? 0);
  const counts = { pushed: 0, blocked: 0, deferred: 0, duplicates: 0, failed: 0 };
  for (const it of items) {
    const bl = blockedFor(it.orgId, it.email);
    if (bl.length) {
      await db.update(pushItems).set({ excluded: true, status: 'skipped', exclusionReason: `Contrôle final : ${[...new Set(bl.map((x) => x.listKey))].join(', ')}` }).where(eq(pushItems.id, it.id));
      counts.blocked += 1;
      continue;
    }
    if (remaining <= 0) {
      await db.update(pushItems).set({ status: 'deferred' }).where(eq(pushItems.id, it.id));
      counts.deferred += 1;
      continue;
    }
    if (simulate) {
      await db.update(pushItems).set({ status: 'pushed', lemlistResponse: { dryRun: true, simulatedAt: new Date().toISOString() } }).where(eq(pushItems.id, it.id));
      remaining -= 1;
      counts.pushed += 1;
      continue;
    }
    let r;
    try {
      r = await pushLeadToLemlist(apiKey!, b.lemlistCampaignId, it.variables as Record<string, string>, { batchStatus: 'pushing', dryRunEnv: opts.dryRunEnv });
    } catch (e) {
      if (e instanceof PushRefused) {
        await db.update(pushBatches).set({ status: 'approved' }).where(eq(pushBatches.id, b.id));
        throw e;
      }
      throw e;
    }
    if (r.status === 'pushed') {
      await db.update(pushItems).set({ status: 'pushed', lemlistResponse: { leadId: r.leadId, pushedAt: new Date().toISOString() }, error: null }).where(eq(pushItems.id, it.id));
      await db.insert(suppressionEntries).values({
        listKey: 'en_sequence',
        organizationId: it.orgId,
        email: it.email?.toLowerCase() ?? null,
        reason: `Poussé dans lemlist (« ${b.lemlistCampaignId} »)`,
        source: 'platform_push',
        externalRef: `push:${it.id}`,
        expiresAt: new Date(Date.now() + EN_SEQUENCE_AFTER_PUSH_DAYS * 86_400_000),
      });
      remaining -= 1;
      counts.pushed += 1;
    } else if (r.status === 'duplicate') {
      await db.update(pushItems).set({ status: 'skipped', exclusionReason: 'Déjà présent dans lemlist', lemlistResponse: { duplicate: true, message: r.message } }).where(eq(pushItems.id, it.id));
      counts.duplicates += 1;
    } else {
      // Failed items stay retryable: a retry of the batch only re-sends `pending` items, so we put retryable ones back.
      await db.update(pushItems).set({ status: r.retryable ? 'pending' : 'failed', error: r.message.slice(0, 500) }).where(eq(pushItems.id, it.id));
      counts.failed += 1;
    }
  }
  const status = counts.deferred > 0 || counts.failed > 0 ? 'partially_failed' : 'pushed';
  await db.update(pushBatches).set({ status }).where(eq(pushBatches.id, b.id));
  return { ...counts, dryRun: simulate, status };
}
