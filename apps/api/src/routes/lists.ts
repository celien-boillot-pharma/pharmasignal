import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  getActiveConfig,
  listMembers,
  listMemberships,
  lists,
  organizations,
  previewList,
  pushBatches,
  refreshList,
  suppressionLists,
} from '@pg/db';
import { FIELD_DEFS, PLAYBOOKS, listDefinitionSchema } from '@pg/shared';
import { MOCK_CAMPAIGNS } from './pushes.js';
import { ALL, EDITORS } from './roles.js';

const listBody = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(''),
  definition: listDefinitionSchema,
  refresh: z.enum(['manual', 'every_run']).default('every_run'),
  lemlistCampaignId: z.string().max(100).nullable().default(null),
});

export const listRoutes: FastifyPluginAsyncZod = async (app) => {
  /** Field catalog for the condition builder, with dynamic enum options. */
  app.get('/api/lists/fields', { config: { auth: ALL } }, async () => {
    const config = await getActiveConfig(app.db);
    const [deps, regions, groupements, suppression] = await Promise.all([
      app.db.selectDistinct({ v: organizations.department }).from(organizations).where(isNull(organizations.deletedAt)).orderBy(organizations.department),
      app.db.selectDistinct({ v: organizations.region }).from(organizations).where(isNull(organizations.deletedAt)).orderBy(organizations.region),
      app.db.selectDistinct({ v: organizations.groupement }).from(organizations).where(isNull(organizations.deletedAt)).orderBy(organizations.groupement),
      app.db.select({ key: suppressionLists.key, label: suppressionLists.label }).from(suppressionLists).orderBy(suppressionLists.label),
    ]);
    const opts = (rows: Array<{ v: string | null }>) => rows.filter((r) => r.v).map((r) => ({ value: r.v as string, label: r.v as string }));
    const signalOptions = config.signalTypes.map((t) => ({ value: t.key, label: t.label }));
    const dynamic: Record<string, Array<{ value: string; label: string }>> = {
      department: opts(deps),
      region: opts(regions),
      groupement: opts(groupements),
      top_signal: signalOptions,
      signal: signalOptions,
      suppression_list: suppression.map((s) => ({ value: s.key, label: s.label })),
    };
    return FIELD_DEFS.map((f) => ({ ...f, options: f.options ?? dynamic[f.key] ?? [] }));
  });

  app.get('/api/lists/playbooks', { config: { auth: ALL } }, async () => PLAYBOOKS);

  app.get('/api/lists', { config: { auth: ALL } }, async () => {
    const rows = await app.db
      .select({
        id: lists.id,
        name: lists.name,
        description: lists.description,
        definition: lists.definition,
        refresh: lists.refresh,
        lemlistCampaignId: lists.lemlistCampaignId,
        updatedAt: lists.updatedAt,
        createdAt: lists.createdAt,
        members: sql<number>`(select count(*)::int from ${listMemberships} where ${listMemberships.listId} = "lists"."id" and ${listMemberships.exitedAt} is null)`,
        enteredWeek: sql<number>`(select count(*)::int from ${listMemberships} where ${listMemberships.listId} = "lists"."id" and ${listMemberships.enteredAt} > now() - interval '7 days')`,
        batches: sql<number>`(select count(*)::int from ${pushBatches} where ${pushBatches.listId} = "lists"."id")`,
        // A scenario's own list (ADR 0009): shown with a badge, edited from the scenario.
        scenarioName: sql<string | null>`(select s.name from scenarios s where s.list_id = "lists"."id" and s.deleted_at is null limit 1)`,
      })
      .from(lists)
      .where(isNull(lists.deletedAt))
      .orderBy(desc(lists.updatedAt));
    return rows.map((r) => ({ ...r, campaignName: MOCK_CAMPAIGNS.find((c) => c.id === r.lemlistCampaignId)?.name ?? null }));
  });

  app.post(
    '/api/lists/preview',
    { config: { auth: ALL }, schema: { body: z.object({ definition: listDefinitionSchema }) } },
    async (req) => previewList(app.db, req.body.definition),
  );

  app.post('/api/lists', { config: { auth: EDITORS }, schema: { body: listBody } }, async (req) => {
    const [list] = await app.db.insert(lists).values({ ...req.body, ownerId: req.user!.id }).returning();
    await app.audit(req, 'list.create', 'list', list!.id, null, req.body);
    const stats = await refreshList(app.db, list!.id);
    return { ...list, stats };
  });

  app.get('/api/lists/:id', { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [list] = await app.db.select().from(lists).where(and(eq(lists.id, req.params.id), isNull(lists.deletedAt)));
    if (!list) return reply.code(404).send({ error: 'not_found', message: 'Liste introuvable.' });
    const history = await app.db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${listMemberships.enteredAt}), 'YYYY-MM-DD')`,
        entered: sql<number>`count(*)::int`,
      })
      .from(listMemberships)
      .where(and(eq(listMemberships.listId, list.id), sql`${listMemberships.enteredAt} > now() - interval '30 days'`))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return { ...list, history };
  });

  app.get(
    '/api/lists/:id/members',
    {
      config: { auth: ALL },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(10).max(200).default(50) }),
      },
    },
    async (req) => listMembers(app.db, req.params.id, req.query.page, req.query.pageSize),
  );

  app.patch(
    '/api/lists/:id',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }), body: listBody.partial() } },
    async (req, reply) => {
      const [before] = await app.db.select().from(lists).where(eq(lists.id, req.params.id));
      if (!before || before.deletedAt) return reply.code(404).send({ error: 'not_found', message: 'Liste introuvable.' });
      const [after] = await app.db.update(lists).set(req.body).where(eq(lists.id, req.params.id)).returning();
      await app.audit(req, 'list.update', 'list', req.params.id, before, after);
      const stats = req.body.definition ? await refreshList(app.db, req.params.id) : undefined;
      return { ...after, stats };
    },
  );

  app.post(
    '/api/lists/:id/refresh',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } },
    async (req) => refreshList(app.db, req.params.id),
  );

  app.delete('/api/lists/:id', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req) => {
    await app.db.update(lists).set({ deletedAt: new Date() }).where(eq(lists.id, req.params.id));
    await app.audit(req, 'list.delete', 'list', req.params.id);
    return { ok: true };
  });
};
