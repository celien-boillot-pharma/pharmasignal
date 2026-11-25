import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getActiveConfig, loadScoringInputs, organizations, recomputeScores, scoreAll, scores, scoringConfigs } from '@pg/db';
import { scoringConfigSchema, type Temperature } from '@pg/shared';
import { ALL, EDITORS } from './roles.js';

const configBody = scoringConfigSchema.omit({ version: true });

export const scoringRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/api/scoring/config', { config: { auth: ALL } }, async () => {
    const config = await getActiveConfig(app.db);
    const versions = await app.db
      .select({
        version: scoringConfigs.version,
        active: scoringConfigs.active,
        note: scoringConfigs.note,
        createdAt: scoringConfigs.createdAt,
        activatedAt: scoringConfigs.activatedAt,
      })
      .from(scoringConfigs)
      .orderBy(desc(scoringConfigs.version));
    return { config, versions };
  });

  /** Impact preview: runs the pure engine on every account with the candidate config. Nothing is written. */
  app.post(
    '/api/scoring/preview',
    { config: { auth: EDITORS }, schema: { body: z.object({ config: configBody }) } },
    async (req) => {
      const now = new Date();
      const candidate = { ...req.body.config, version: 0 };
      const inputs = await loadScoringInputs(app.db);
      const next = scoreAll(inputs, candidate, now);
      const current = await app.db
        .select({ id: scores.organizationId, temperature: scores.temperature, total: scores.total, name: organizations.name })
        .from(scores)
        .innerJoin(organizations, eq(organizations.id, scores.organizationId));
      const currentById = new Map(current.map((c) => [c.id, c]));

      const transitions: Record<string, number> = {};
      const samples: Array<{ id: string; name: string; from: Temperature; to: Temperature; totalFrom: number; totalTo: number }> = [];
      let changed = 0;
      const after: Record<Temperature, number> = { hot: 0, warm: 0, cold: 0 };
      for (const r of next) {
        if (r.excluded) continue;
        after[r.temperature] += 1;
        const cur = currentById.get(r.organizationId);
        if (!cur || cur.temperature === r.temperature) continue;
        changed += 1;
        const k = `${cur.temperature}->${r.temperature}`;
        transitions[k] = (transitions[k] ?? 0) + 1;
        if (samples.length < 15) {
          samples.push({ id: r.organizationId, name: cur.name, from: cur.temperature, to: r.temperature, totalFrom: cur.total, totalTo: r.total });
        }
      }
      return { scored: next.length, changed, transitions, after, samples };
    },
  );

  app.post(
    '/api/scoring/configs',
    {
      config: { auth: EDITORS },
      schema: { body: z.object({ config: configBody, note: z.string().trim().min(3).max(500) }) },
    },
    async (req) => {
      const before = await getActiveConfig(app.db);
      const version = await app.db.transaction(async (tx) => {
        const [max] = await tx.select({ v: sql<number>`coalesce(max(${scoringConfigs.version}), 0)::int` }).from(scoringConfigs);
        const v = (max?.v ?? 0) + 1;
        await tx.update(scoringConfigs).set({ active: false }).where(eq(scoringConfigs.active, true));
        await tx.insert(scoringConfigs).values({
          version: v,
          config: { ...req.body.config, version: v },
          active: true,
          note: req.body.note,
          createdBy: req.user!.id,
          activatedAt: new Date(),
        });
        return v;
      });
      await app.audit(req, 'scoring.activate', 'scoring_config', String(version), before, { ...req.body.config, version });
      const scored = await recomputeScores(app.db);
      return { version, scored };
    },
  );

  app.post(
    '/api/scoring/configs/:version/activate',
    { config: { auth: EDITORS }, schema: { params: z.object({ version: z.coerce.number().int().positive() }) } },
    async (req, reply) => {
      const [target] = await app.db.select().from(scoringConfigs).where(eq(scoringConfigs.version, req.params.version));
      if (!target) return reply.code(404).send({ error: 'not_found', message: 'Version introuvable.' });
      await app.db.transaction(async (tx) => {
        await tx.update(scoringConfigs).set({ active: false }).where(eq(scoringConfigs.active, true));
        await tx.update(scoringConfigs).set({ active: true, activatedAt: new Date() }).where(eq(scoringConfigs.version, target.version));
      });
      await app.audit(req, 'scoring.rollback', 'scoring_config', String(target.version));
      return { version: target.version, scored: await recomputeScores(app.db) };
    },
  );
};
