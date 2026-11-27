import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { buildVariables } from '@pg/shared';
import type { Db } from './index.js';
import { activeSuppression } from './dsl-compiler.js';
import { targetContacts } from './lists-service.js';
import { getActiveConfig } from './scoring-service.js';
import { organizations, pushBatches, pushItems, scores, signals, suppressionEntries } from './schema.js';

/**
 * Prepares a push batch in `pending_review` (never pushes): picks each account's decision maker, builds the
 * lemlist variables, and pre-excludes blacklisted contacts (by organization and by email) or contacts without email.
 * Shared by the « Préparer un envoi » screen and by scenarios (ADR 0009), so both apply exactly the same checks.
 */
export async function preparePushBatch(
  db: Db,
  opts: { listId: string; orgIds: string[]; lemlistCampaignId: string; createdBy: string | null; dryRun: boolean },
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
    .values({ listId: opts.listId, lemlistCampaignId: opts.lemlistCampaignId, status: 'pending_review', createdBy: opts.createdBy, dryRun: opts.dryRun })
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
