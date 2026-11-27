import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listLemlistCampaigns } from '@pg/connectors';
import { PushRefused } from '@pg/connectors/push';
import {
  activeSuppression,
  connectorContext,
  connectors,
  contacts,
  listMemberships,
  lists,
  latestEnrichments,
  DAILY_CAP_PER_CAMPAIGN,
  executePush,
  preparePushBatch,
  PushNotAllowed,
  pushBatches,
  pushItems,
  refreshList,
  suppressionEntries,
  users,
} from '@pg/db';
import { HARD_BLOCK_LISTS, validateVariables, type EnrichmentFact, type LemlistVariables } from '@pg/shared';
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
export { DAILY_CAP_PER_CAMPAIGN };

type Campaign = { id: string; name: string; status?: string; steps?: number };

const variablesSchema = z.record(z.string().max(40), z.string().max(2000));

export const pushRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const dryRun = env.LEMLIST_DRY_RUN !== 'false';

  /** lemlist API key when the connector has been tested successfully, else null (mock campaigns). */
  const lemlistKey = async (): Promise<string | null> => {
    const [row] = await app.db.select({ ok: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'lemlist'));
    if (!row?.ok) return null;
    const ctx = await connectorContext(app.db, 'lemlist', env.MASTER_KEY);
    return ctx.secrets.apiKey ?? null;
  };
  let cache: { at: number; campaigns: Campaign[] } | null = null;
  const campaigns = async (): Promise<{ mock: boolean; campaigns: Campaign[] }> => {
    const key = await lemlistKey();
    if (!key) return { mock: true, campaigns: [...MOCK_CAMPAIGNS] };
    if (!cache || Date.now() - cache.at > 5 * 60_000) {
      try {
        cache = { at: Date.now(), campaigns: (await listLemlistCampaigns(key)).filter((c) => c.status !== 'archived') };
      } catch (e) {
        app.log.warn({ err: (e as Error).message }, 'lemlist campaigns unavailable');
        if (!cache) return { mock: false, campaigns: [] };
      }
    }
    return { mock: false, campaigns: cache.campaigns };
  };
  const campaignName = (list: Campaign[], id: string) => list.find((c) => c.id === id)?.name ?? MOCK_CAMPAIGNS.find((c) => c.id === id)?.name ?? id;

  app.get('/api/lemlist/campaigns', { config: { auth: ALL } }, async () => ({ ...(await campaigns()), dryRun }));

  app.get('/api/push-batches', { config: { auth: ALL } }, async () => {
    const rows = await app.db
      .select({
        id: pushBatches.id,
        status: pushBatches.status,
        lemlistCampaignId: pushBatches.lemlistCampaignId,
        itemCount: pushBatches.itemCount,
        dryRun: pushBatches.dryRun,
        autoApproved: pushBatches.autoApproved,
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
    const list = (await campaigns()).campaigns;
    return rows.map((r) => ({ ...r, campaignName: campaignName(list, r.lemlistCampaignId) }));
  });

  /** Prepare a batch: refresh the list, pick each account's decision maker, build and validate variables. */
  app.post(
    '/api/push-batches',
    { config: { auth: EDITORS }, schema: { body: z.object({ listId: z.string().uuid(), lemlistCampaignId: z.string().max(100) }) } },
    async (req, reply) => {
      const { listId, lemlistCampaignId } = req.body;
      if (!(await campaigns()).campaigns.some((c) => c.id === lemlistCampaignId)) return reply.code(400).send({ error: 'campaign', message: 'Campagne inconnue.' });
      const [list] = await app.db.select().from(lists).where(and(eq(lists.id, listId), isNull(lists.deletedAt)));
      if (!list) return reply.code(404).send({ error: 'not_found', message: 'Liste introuvable.' });
      await refreshList(app.db, listId);

      const members = await app.db
        .select({ orgId: listMemberships.organizationId })
        .from(listMemberships)
        .where(and(eq(listMemberships.listId, listId), isNull(listMemberships.exitedAt)));
      const orgIds = members.map((m) => m.orgId);
      if (orgIds.length === 0) return reply.code(400).send({ error: 'empty', message: 'La liste est vide.' });

      const batch = await preparePushBatch(app.db, { listId, orgIds, lemlistCampaignId, createdBy: req.user!.id, dryRun });
      await app.audit(req, 'push.prepare', 'push_batch', batch.id, null, { listId, lemlistCampaignId, items: batch.items, dryRun });
      return { id: batch.id, items: batch.items };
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
    const enrich = await latestEnrichments(app.db, [...new Set(items.map((i) => i.organizationId))]);
    return {
      ...batch.b,
      listName: batch.listName,
      approverName: batch.approver,
      campaign: (await campaigns()).campaigns.find((c) => c.id === batch.b.lemlistCampaignId) ?? null,
      dailyCap: DAILY_CAP_PER_CAMPAIGN,
      items: items.map((it) => {
        const v = it.variables as LemlistVariables;
        const e = enrich.get(it.organizationId);
        const facts = ((e?.facts ?? []) as EnrichmentFact[]).filter((f) => f.kept);
        // Numbers quoted from kept, sourced facts are verifiable (anti-hallucination check, §9.2).
        return {
          ...it,
          enrichment: e ? { id: e.id, status: e.status, factsKept: facts.length, hasHook: !!e.hook, finishedAt: e.finishedAt } : null,
          issues: validateVariables(v, `${v.signalEvidence ?? ''} ${facts.map((f) => f.text).join(' ')}`, it.emailStatus),
        };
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
      // Hard blocks (simulator sequence running, opt-out) can never be re-included by hand (ADR 0008).
      if (req.body.excluded === false && before.contactId) {
        const [c] = await app.db.select({ orgId: contacts.organizationId, email: contacts.email }).from(contacts).where(eq(contacts.id, before.contactId));
        const [hard] = c
          ? await app.db
              .select({ listKey: suppressionEntries.listKey })
              .from(suppressionEntries)
              .where(and(inArray(suppressionEntries.listKey, [...HARD_BLOCK_LISTS]), activeSuppression, or(eq(suppressionEntries.organizationId, c.orgId), c.email ? sql`lower(${suppressionEntries.email}) = ${c.email.toLowerCase()}` : sql`false`)))
              .limit(1)
          : [];
        if (hard) return reply.code(409).send({ error: 'hard_block', message: hard.listKey === 'sequence_simulateur' ? 'Séquence de relance simulateur en cours : aucun email ni séquence possible avant sa fin.' : 'Contact désinscrit : ré-inclusion impossible.' });
      }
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
    try {
      const r = await executePush(app.db, req.params.id, { dryRunEnv: env.LEMLIST_DRY_RUN, lemlistApiKey: lemlistKey });
      const { status: _status, dryRun: simulate, ...counts } = r;
      await app.audit(req, 'push.execute', 'push_batch', req.params.id, null, { ...counts, dryRun: simulate });
      return r;
    } catch (e) {
      if (e instanceof PushNotAllowed) return reply.code(e.code === 'not_found' ? 404 : e.code === 'not_connected' ? 400 : 409).send({ error: e.code, message: e.message });
      if (e instanceof PushRefused) return reply.code(409).send({ error: 'refused', message: e.message });
      throw e;
    }
  });
};
