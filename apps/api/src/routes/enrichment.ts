import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { claudeSettings, enrichments, monthSpendUsd, organizations, regenerateHook, requestEnrichment, setFactKept } from '@pg/db';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/** Enrichment with Claude (ADR 0010): queue a run, review sourced facts, regenerate the accroche. */
export const enrichmentRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const idParam = z.object({ id: z.string().uuid() });

  const usage = async () => {
    const s = await claudeSettings(app.db, env.MASTER_KEY);
    const spentUsd = await monthSpendUsd(app.db);
    const start = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const [c] = await app.db.select({ n: sql<number>`count(*)::int` }).from(enrichments).where(and(eq(enrichments.status, 'done'), gte(enrichments.finishedAt, start)));
    return {
      configured: s.enabled,
      researchModel: s.cfg.researchModel,
      writingModel: s.cfg.writingModel,
      budgetEur: s.cfg.monthlyBudgetEur,
      spentEur: Math.round(spentUsd * s.cfg.eurPerUsd * 100) / 100,
      doneThisMonth: c?.n ?? 0,
      avgEur: c?.n ? Math.round(((spentUsd * s.cfg.eurPerUsd) / c.n) * 1000) / 1000 : null,
    };
  };

  app.get('/api/enrichment/usage', { config: { auth: ALL } }, usage);

  app.get('/api/organizations/:id/enrichment', { config: { auth: ALL }, schema: { params: idParam } }, async (req) => {
    const [last] = await app.db.select().from(enrichments).where(eq(enrichments.organizationId, req.params.id)).orderBy(desc(enrichments.createdAt)).limit(1);
    return { enrichment: last ?? null, usage: await usage() };
  });

  app.post(
    '/api/organizations/:id/enrich',
    { config: { auth: EDITORS }, schema: { params: idParam, body: z.object({ force: z.boolean().default(false) }).default({ force: false }) } },
    async (req, reply) => {
      const [o] = await app.db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, req.params.id));
      if (!o) return reply.code(404).send({ error: 'not_found', message: 'Officine introuvable.' });
      const s = await claudeSettings(app.db, env.MASTER_KEY);
      if (!s.enabled) return reply.code(400).send({ error: 'not_configured', message: 'Ajoutez la clé API Anthropic dans Connecteurs → Claude, puis testez la connexion.' });
      const r = await requestEnrichment(app.db, req.params.id, { trigger: 'manual', userId: req.user!.id, force: req.body.force, cacheDays: s.cfg.cacheDays });
      if (!r.reused) await app.audit(req, 'enrichment.request', 'organization', req.params.id, null, { enrichmentId: r.id, force: req.body.force });
      return r;
    },
  );

  app.patch(
    '/api/enrichments/:id/facts/:factId',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid(), factId: z.string().max(20) }), body: z.object({ kept: z.boolean() }) } },
    async (req) => ({ facts: await setFactKept(app.db, req.params.id, req.params.factId, req.body.kept) }),
  );

  app.post('/api/enrichments/:id/hook', { config: { auth: EDITORS }, schema: { params: idParam } }, async (req, reply) => {
    try {
      const r = await regenerateHook(app.db, req.params.id, { masterKey: env.MASTER_KEY });
      await app.audit(req, 'enrichment.regenerate_hook', 'enrichment', req.params.id, null, { applied: r.applied });
      return r;
    } catch (e) {
      return reply.code(400).send({ error: 'hook', message: (e as Error).message });
    }
  });
};
