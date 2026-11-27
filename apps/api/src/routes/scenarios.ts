import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  contacts,
  createScenario,
  deleteScenario,
  organizations,
  previewList,
  runScenario,
  scenarioEvents,
  scenarioListDefinition,
  scenarios,
  updateScenario,
  users,
} from '@pg/db';
import { rootConditionSchema, SCENARIO_TEMPLATES, scenarioInputSchema, type ScenarioInput } from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/** Scenarios (ADR 0009): built by growth users; they never push, at most prepare a batch « à valider ». */
export const scenarioRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const dryRun = env.LEMLIST_DRY_RUN !== 'false';
  const idParam = z.object({ id: z.string().uuid() });
  const load = async (id: string) => (await app.db.select().from(scenarios).where(and(eq(scenarios.id, id), isNull(scenarios.deletedAt))))[0];

  app.get('/api/scenarios', { config: { auth: ALL } }, async () => {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const rows = await app.db
      .select({
        s: scenarios,
        createdByName: users.name,
        handled7d: sql<number>`(select count(*)::int from ${scenarioEvents} e where e.scenario_id = ${scenarios.id} and e.action in ('added', 'batch_prepared') and e.created_at >= ${since})`,
        shadow7d: sql<number>`(select count(*)::int from ${scenarioEvents} e where e.scenario_id = ${scenarios.id} and e.action = 'would_handle' and e.created_at >= ${since})`,
        members: sql<number>`(select count(*)::int from list_memberships m where m.list_id = ${scenarios.listId} and m.exited_at is null)`,
      })
      .from(scenarios)
      .leftJoin(users, eq(users.id, scenarios.createdBy))
      .where(isNull(scenarios.deletedAt))
      .orderBy(desc(scenarios.createdAt));
    return rows.map((r) => ({ ...r.s, createdByName: r.createdByName, handled7d: r.handled7d, shadow7d: r.shadow7d, members: r.members }));
  });

  app.get('/api/scenarios/templates', { config: { auth: ALL } }, async () => SCENARIO_TEMPLATES);

  app.post('/api/scenarios/preview', { config: { auth: EDITORS }, schema: { body: z.object({ condition: rootConditionSchema }) } }, async (req) =>
    previewList(app.db, scenarioListDefinition(req.body.condition), 10),
  );

  app.post('/api/scenarios', { config: { auth: EDITORS }, schema: { body: scenarioInputSchema } }, async (req) => {
    const id = await createScenario(app.db, req.body as ScenarioInput, req.user!.id);
    await app.audit(req, 'scenario.create', 'scenario', id, null, req.body);
    return { id };
  });

  app.put('/api/scenarios/:id', { config: { auth: EDITORS }, schema: { params: idParam, body: scenarioInputSchema } }, async (req, reply) => {
    const before = await load(req.params.id);
    if (!before) return reply.code(404).send({ error: 'not_found', message: 'Scénario introuvable.' });
    await updateScenario(app.db, req.params.id, req.body as ScenarioInput);
    await app.audit(req, 'scenario.update', 'scenario', req.params.id, { mode: before.mode, enabled: before.enabled, condition: before.condition, lemlistCampaignId: before.lemlistCampaignId, dailyCap: before.dailyCap }, req.body);
    return { ok: true };
  });

  app.delete('/api/scenarios/:id', { config: { auth: EDITORS }, schema: { params: idParam } }, async (req, reply) => {
    const before = await load(req.params.id);
    if (!before) return reply.code(404).send({ error: 'not_found', message: 'Scénario introuvable.' });
    await deleteScenario(app.db, req.params.id);
    await app.audit(req, 'scenario.delete', 'scenario', req.params.id, { name: before.name, mode: before.mode }, null);
    return { ok: true };
  });

  app.post('/api/scenarios/:id/run', { config: { auth: EDITORS }, schema: { params: idParam } }, async (req, reply) => {
    if (!(await load(req.params.id))) return reply.code(404).send({ error: 'not_found', message: 'Scénario introuvable.' });
    const summary = await runScenario(app.db, req.params.id, { dryRun });
    await app.audit(req, 'scenario.run', 'scenario', req.params.id, null, summary);
    return summary;
  });

  app.get('/api/scenarios/:id/events', { config: { auth: ALL }, schema: { params: idParam } }, async (req, reply) => {
    if (!(await load(req.params.id))) return reply.code(404).send({ error: 'not_found', message: 'Scénario introuvable.' });
    return app.db
      .select({
        id: scenarioEvents.id,
        createdAt: scenarioEvents.createdAt,
        mode: scenarioEvents.mode,
        action: scenarioEvents.action,
        batchId: scenarioEvents.batchId,
        detail: scenarioEvents.detail,
        organizationId: scenarioEvents.organizationId,
        organizationName: organizations.name,
        city: organizations.city,
        contactName: sql<string | null>`nullif(trim(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')), '')`,
      })
      .from(scenarioEvents)
      .innerJoin(organizations, eq(organizations.id, scenarioEvents.organizationId))
      .leftJoin(contacts, eq(contacts.id, scenarioEvents.contactId))
      .where(and(eq(scenarioEvents.scenarioId, req.params.id), gte(scenarioEvents.createdAt, new Date(Date.now() - 90 * 86_400_000))))
      .orderBy(desc(scenarioEvents.createdAt))
      .limit(300);
  });
};
