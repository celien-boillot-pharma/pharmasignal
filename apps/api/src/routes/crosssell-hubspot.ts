import { desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listHubspotOwners, type HubspotOwner } from '@pg/connectors/hubspot-write';
import { connectorContext, connectors, executeHubspotAction, HUBSPOT_ACTION_MAX, HubspotActionError, hubspotActionBatches, resolveCrossSellTargets, users } from '@pg/db';
import type { Env } from '../env.js';
import { EDITORS } from './roles.js';

/**
 * « Envoyer vers HubSpot » from the cross-sell page (ADR 0020). Under /api/crosssell, so the page-visibility guard
 * (ADR 0019) applies. Only adds tasks or notes; real writes need HUBSPOT_WRITE_DRY_RUN=false.
 */
const params = z
  .object({
    kind: z.enum(['task', 'note']),
    taskType: z.enum(['CALL', 'EMAIL', 'TODO']).optional(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    ownerId: z.string().regex(/^\d{1,20}$/).nullable().optional(),
    subject: z.string().trim().max(250).optional(),
    body: z.string().trim().min(1).max(5000),
  })
  .refine((p) => p.kind === 'note' || (p.subject && p.dueDate), { message: 'Une tâche a besoin d’un titre et d’une échéance.' });
const selection = z.object({ ids: z.array(z.string().uuid()).min(1).max(HUBSPOT_ACTION_MAX), params });

export const crossSellHubspotRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const token = async (): Promise<string | null> => {
    const [row] = await app.db.select({ ok: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'hubspot'));
    if (!row?.ok) return null;
    const ctx = await connectorContext(app.db, 'hubspot', env.MASTER_KEY);
    return ctx.secrets.token ?? null;
  };

  let ownersCache: { at: number; owners: HubspotOwner[] } | null = null;
  /** Read-only list of HubSpot users, to assign tasks (cached 10 min). */
  app.get('/api/crosssell/hubspot/owners', { config: { auth: EDITORS } }, async () => {
    if (ownersCache && Date.now() - ownersCache.at < 600_000) return { owners: ownersCache.owners, error: null, dryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false' };
    const t = await token();
    if (!t) return { owners: [], error: 'HubSpot n’est pas connecté.', dryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false' };
    try {
      const owners = await listHubspotOwners(t);
      ownersCache = { at: Date.now(), owners };
      return { owners, error: null, dryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false' };
    } catch (e) {
      return { owners: [], error: `Utilisateurs HubSpot illisibles : ${(e as Error).message}`, dryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false' };
    }
  });

  /** Who would receive the action, who is skipped and why. Writes nothing. */
  app.post('/api/crosssell/hubspot/preview', { config: { auth: EDITORS }, schema: { body: selection } }, async (req) => {
    const targets = await resolveCrossSellTargets(app.db, req.body.ids, req.body.params);
    const counts = { ready: 0, no_hubspot: 0, blocked: 0, duplicate: 0 };
    for (const t of targets) counts[t.status]++;
    return { dryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false', counts, targets: targets.map(({ vars: _v, ...t }) => t) };
  });

  app.post(
    '/api/crosssell/hubspot/send',
    { config: { auth: EDITORS, rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { body: selection.extend({ confirm: z.literal(true) }) } },
    async (req, reply) => {
      try {
        const r = await executeHubspotAction(app.db, { source: 'crosssell', ids: req.body.ids, params: req.body.params, userId: req.user!.id, dryRunEnv: env.HUBSPOT_WRITE_DRY_RUN, token });
        await app.audit(req, r.dryRun ? 'hubspot.action.simulate' : 'hubspot.action.send', 'hubspot_action_batch', r.batchId, null, { source: 'crosssell', kind: req.body.params.kind, taskType: req.body.params.taskType, counts: r.counts });
        return r;
      } catch (e) {
        if (e instanceof HubspotActionError) return reply.code(e.code === 'not_connected' ? 409 : 400).send({ error: e.code, message: e.message });
        throw e;
      }
    },
  );

  app.get('/api/crosssell/hubspot/history', { config: { auth: EDITORS } }, async () =>
    app.db
      .select({ id: hubspotActionBatches.id, kind: hubspotActionBatches.kind, params: hubspotActionBatches.params, dryRun: hubspotActionBatches.dryRun, counts: hubspotActionBatches.counts, createdAt: hubspotActionBatches.createdAt, by: users.name })
      .from(hubspotActionBatches)
      .leftJoin(users, eq(users.id, hubspotActionBatches.createdBy))
      .where(eq(hubspotActionBatches.source, 'crosssell'))
      .orderBy(desc(hubspotActionBatches.createdAt))
      .limit(20),
  );
};
