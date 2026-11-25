import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  activeSuppression,
  contacts,
  getActiveConfig,
  listMemberships,
  lists,
  organizations,
  pushBatches,
  pushItems,
  refreshList,
  scores,
  signals,
  suppressionEntries,
  targetContacts,
  users,
} from '@pg/db';
import { buildVariables, validateVariables, type LemlistVariables } from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/** lemlist connector is mocked until credentials are configured (docs/SOURCES.md, section lemlist). */
export const MOCK_CAMPAIGNS = [
  { id: 'cam_mock_new_owners', name: 'Nouveaux titulaires — séquence 4 étapes', steps: 4 },
  { id: 'cam_mock_fiscal', name: 'Clôture d’exercice — 3 emails', steps: 3 },
  { id: 'cam_mock_openings', name: 'Ouvertures d’officines — email + LinkedIn', steps: 5 },
  { id: 'cam_mock_regulation', name: 'Réglementation 16/11 — 3 emails', steps: 3 },
  { id: 'cam_mock_generic', name: 'Prospection générique — 4 étapes', steps: 4 },
] as const;
export const DAILY_CAP_PER_CAMPAIGN = 150;

const variablesSchema = z.record(z.string().max(40), z.string().max(2000));

export const pushRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const dryRun = env.LEMLIST_DRY_RUN !== 'false';

  app.get('/api/lemlist/campaigns', { config: { auth: ALL } }, async () => ({ mock: true, campaigns: MOCK_CAMPAIGNS }));

  app.get('/api/push-batches', { config: { auth: ALL } }, async () => {
    const rows = await app.db
      .select({
        id: pushBatches.id,
        status: pushBatches.status,
        lemlistCampaignId: pushBatches.lemlistCampaignId,
        itemCount: pushBatches.itemCount,
        dryRun: pushBatches.dryRun,
        createdAt: pushBatches.createdAt,
        approvedAt: pushBatches.approvedAt,
        listId: pushBatches.listId,
        listName: lists.name,
        createdBy: users.name,
        included: sql<number>`(select count(*)::int from ${pushItems} where ${pushItems.batchId} = ${pushBatches.id} and not ${pushItems.excluded})`,
        pushed: sql<number>`(select count(*)::int from ${pushItems} where ${pushItems.batchId} = ${pushBatches.id} and ${pushItems.status} = 'pushed')`,
      })
      .from(pushBatches)
      .leftJoin(lists, eq(lists.id, pushBatches.listId))
      .leftJoin(users, eq(users.id, pushBatches.createdBy))
      .orderBy(desc(pushBatches.createdAt));
    return rows.map((r) => ({ ...r, campaignName: MOCK_CAMPAIGNS.find((c) => c.id === r.lemlistCampaignId)?.name ?? r.lemlistCampaignId }));
  });

  /** Prepare a batch: refresh the list, pick each account's decision maker, build and validate variables. */
  app.post(
    '/api/push-batches',
    { config: { auth: EDITORS }, schema: { body: z.object({ listId: z.string().uuid(), lemlistCampaignId: z.string().max(100) }) } },
    async (req, reply) => {
      const { listId, lemlistCampaignId } = req.body;
      if (!MOCK_CAMPAIGNS.some((c) => c.id === lemlistCampaignId)) return reply.code(400).send({ error: 'campaign', message: 'Campagne inconnue.' });
      const [list] = await app.db.select().from(lists).where(and(eq(lists.id, listId), isNull(lists.deletedAt)));
      if (!list) return reply.code(404).send({ error: 'not_found', message: 'Liste introuvable.' });
      await refreshList(app.db, listId);

      const members = await app.db
        .select({ orgId: listMemberships.organizationId })
        .from(listMemberships)
        .where(and(eq(listMemberships.listId, listId), isNull(listMemberships.exitedAt)));
      const orgIds = members.map((m) => m.orgId);
      if (orgIds.length === 0) return reply.code(400).send({ error: 'empty', message: 'La liste est vide.' });

      const config = await getActiveConfig(app.db);
      const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
      const [orgRows, targets, supp, evidenceRows] = await Promise.all([
        app.db.select({ o: organizations, s: scores }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(inArray(organizations.id, orgIds)),
        targetContacts(app.db, orgIds),
        app.db.select({ orgId: suppressionEntries.organizationId, listKey: suppressionEntries.listKey }).from(suppressionEntries).where(and(inArray(suppressionEntries.organizationId, orgIds), activeSuppression)),
        app.db
          .selectDistinctOn([signals.organizationId, signals.signalTypeKey], { orgId: signals.organizationId, key: signals.signalTypeKey, excerpt: sql<string | null>`${signals.evidence}->>'excerpt'` })
          .from(signals)
          .where(inArray(signals.organizationId, orgIds))
          .orderBy(signals.organizationId, signals.signalTypeKey, desc(signals.occurredAt)),
      ]);
      const suppByOrg = Map.groupBy(supp, (s) => s.orgId);
      const evidence = new Map(evidenceRows.map((e) => [`${e.orgId}:${e.key}`, e.excerpt]));

      const items: Array<typeof pushItems.$inferInsert> = [];
      const [batch] = await app.db
        .insert(pushBatches)
        .values({ listId, lemlistCampaignId, status: 'pending_review', createdBy: req.user!.id, dryRun })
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
        const blocked = suppByOrg.get(o.id);
        const noEmail = !c.email || c.emailStatus === 'invalid';
        items.push({
          batchId: batch!.id,
          contactId: c.id,
          variables,
          excluded: !!blocked || noEmail,
          exclusionReason: blocked ? `Blacklist : ${blocked.map((b) => b.listKey).join(', ')}` : noEmail ? 'Pas d’email valide' : null,
        });
      }
      for (let i = 0; i < items.length; i += 500) await app.db.insert(pushItems).values(items.slice(i, i + 500));
      await app.db.update(pushBatches).set({ itemCount: items.length }).where(eq(pushBatches.id, batch!.id));
      await app.audit(req, 'push.prepare', 'push_batch', batch!.id, null, { listId, lemlistCampaignId, items: items.length, dryRun });
      return { id: batch!.id, items: items.length };
    },
  );

  app.get('/api/push-batches/:id', { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [batch] = await app.db
      .select({ b: pushBatches, listName: lists.name, approver: users.name })
      .from(pushBatches)
      .leftJoin(lists, eq(lists.id, pushBatches.listId))
      .leftJoin(users, eq(users.id, pushBatches.approvedBy))
      .where(eq(pushBatches.id, req.params.id));
    if (!batch) return reply.code(404).send({ error: 'not_found', message: 'Envoi introuvable.' });
    const items = await app.db
      .select({
        id: pushItems.id,
        variables: pushItems.variables,
        excluded: pushItems.excluded,
        exclusionReason: pushItems.exclusionReason,
        status: pushItems.status,
        error: pushItems.error,
        lemlistResponse: pushItems.lemlistResponse,
        emailStatus: contacts.emailStatus,
        organizationId: contacts.organizationId,
      })
      .from(pushItems)
      .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
      .where(eq(pushItems.batchId, req.params.id))
      .orderBy(pushItems.excluded, sql`(${pushItems.variables}->>'score')::int desc`);
    return {
      ...batch.b,
      listName: batch.listName,
      approverName: batch.approver,
      campaign: MOCK_CAMPAIGNS.find((c) => c.id === batch.b.lemlistCampaignId) ?? null,
      dailyCap: DAILY_CAP_PER_CAMPAIGN,
      items: items.map((it) => {
        const v = it.variables as LemlistVariables;
        return { ...it, issues: validateVariables(v, v.signalEvidence, it.emailStatus) };
      }),
    };
  });

  const editable = async (batchId: string) => {
    const [b] = await app.db.select({ status: pushBatches.status }).from(pushBatches).where(eq(pushBatches.id, batchId));
    return b?.status === 'pending_review';
  };

  app.patch(
    '/api/push-items/:id',
    {
      config: { auth: EDITORS },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ variables: variablesSchema.optional(), excluded: z.boolean().optional(), exclusionReason: z.string().max(300).nullable().optional() }),
      },
    },
    async (req, reply) => {
      const [before] = await app.db.select().from(pushItems).where(eq(pushItems.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Élément introuvable.' });
      if (!(await editable(before.batchId))) return reply.code(409).send({ error: 'locked', message: 'Envoi déjà validé : modification impossible.' });
      const [after] = await app.db
        .update(pushItems)
        .set({
          ...(req.body.variables ? { variables: { ...(before.variables as object), ...req.body.variables } } : {}),
          ...(req.body.excluded !== undefined ? { excluded: req.body.excluded, exclusionReason: req.body.excluded ? (req.body.exclusionReason ?? 'Exclu manuellement') : null } : {}),
        })
        .where(eq(pushItems.id, req.params.id))
        .returning();
      await app.audit(req, 'push_item.edit', 'push_item', req.params.id, before, after);
      return after;
    },
  );

  app.post('/api/push-batches/:id/approve', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    if (!(await editable(req.params.id))) return reply.code(409).send({ error: 'state', message: 'Seul un envoi « à valider » peut être validé.' });
    const [included] = await app.db.select({ n: sql<number>`count(*)::int` }).from(pushItems).where(and(eq(pushItems.batchId, req.params.id), eq(pushItems.excluded, false)));
    if (!included?.n) return reply.code(400).send({ error: 'empty', message: 'Aucun contact inclus.' });
    await app.db.update(pushBatches).set({ status: 'approved', approvedBy: req.user!.id, approvedAt: new Date() }).where(eq(pushBatches.id, req.params.id));
    await app.audit(req, 'push.approve', 'push_batch', req.params.id, null, { included: included.n });
    return { ok: true };
  });

  app.post('/api/push-batches/:id/cancel', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [b] = await app.db.select().from(pushBatches).where(eq(pushBatches.id, req.params.id));
    if (!b || !['draft', 'pending_review', 'approved'].includes(b.status)) return reply.code(409).send({ error: 'state', message: 'Cet envoi ne peut plus être annulé.' });
    await app.db.update(pushBatches).set({ status: 'cancelled' }).where(eq(pushBatches.id, b.id));
    await app.audit(req, 'push.cancel', 'push_batch', b.id);
    return { ok: true };
  });

  /**
   * Push. Code guard rails (§9.3.5): refuses any batch not `approved`; never calls lemlist while LEMLIST_DRY_RUN=true.
   * Last-minute check (§8.3) re-reads blacklists; daily cap per campaign defers the overflow.
   */
  app.post('/api/push-batches/:id/push', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [b] = await app.db.select().from(pushBatches).where(eq(pushBatches.id, req.params.id));
    if (!b) return reply.code(404).send({ error: 'not_found', message: 'Envoi introuvable.' });
    if (b.status !== 'approved') return reply.code(409).send({ error: 'not_approved', message: 'Refusé : l’envoi doit être validé par un humain.' });
    if (!dryRun) return reply.code(501).send({ error: 'not_connected', message: 'Connecteur lemlist non branché : seul le mode simulation (dry-run) est disponible.' });

    await app.db.update(pushBatches).set({ status: 'pushing' }).where(eq(pushBatches.id, b.id));
    const items = await app.db
      .select({ id: pushItems.id, orgId: contacts.organizationId })
      .from(pushItems)
      .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
      .where(and(eq(pushItems.batchId, b.id), eq(pushItems.excluded, false), eq(pushItems.status, 'pending')));
    const blocked = await app.db
      .select({ orgId: suppressionEntries.organizationId, listKey: suppressionEntries.listKey })
      .from(suppressionEntries)
      .where(and(inArray(suppressionEntries.organizationId, items.map((i) => i.orgId).concat(['00000000-0000-0000-0000-000000000000'])), activeSuppression));
    const blockedByOrg = Map.groupBy(blocked, (x) => x.orgId);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [today] = await app.db
      .select({ n: sql<number>`count(*)::int` })
      .from(pushItems)
      .innerJoin(pushBatches, eq(pushBatches.id, pushItems.batchId))
      .where(and(eq(pushBatches.lemlistCampaignId, b.lemlistCampaignId), eq(pushItems.status, 'pushed'), gte(pushItems.updatedAt, startOfDay)));
    let remaining = DAILY_CAP_PER_CAMPAIGN - (today?.n ?? 0);
    const counts = { pushed: 0, blocked: 0, deferred: 0 };
    for (const it of items) {
      const bl = blockedByOrg.get(it.orgId);
      if (bl) {
        await app.db.update(pushItems).set({ excluded: true, status: 'skipped', exclusionReason: `Contrôle final : ${bl.map((x) => x.listKey).join(', ')}` }).where(eq(pushItems.id, it.id));
        counts.blocked += 1;
      } else if (remaining <= 0) {
        await app.db.update(pushItems).set({ status: 'deferred' }).where(eq(pushItems.id, it.id));
        counts.deferred += 1;
      } else {
        await app.db.update(pushItems).set({ status: 'pushed', lemlistResponse: { dryRun: true, simulatedAt: new Date().toISOString() } }).where(eq(pushItems.id, it.id));
        remaining -= 1;
        counts.pushed += 1;
      }
    }
    const status = counts.deferred > 0 ? 'partially_failed' : 'pushed';
    await app.db.update(pushBatches).set({ status }).where(eq(pushBatches.id, b.id));
    await app.audit(req, 'push.execute', 'push_batch', b.id, null, { ...counts, dryRun: true });
    return { ...counts, dryRun: true, status };
  });
};
