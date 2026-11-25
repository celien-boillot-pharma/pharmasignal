import { and, desc, eq, gte, inArray, isNull, ne, not, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  activeSuppression,
  compileCondition,
  getActiveConfig,
  identityMatches,
  organizations,
  pushBatches,
  scores,
  signals,
  suppressionEntries,
  suppressionLists,
  suppressionRules,
  users,
} from '@pg/db';
import { rootConditionSchema } from '@pg/shared';
import type { Env } from '../env.js';
import { DAILY_CAP_PER_CAMPAIGN } from './pushes.js';
import { ADMINS, ALL, EDITORS } from './roles.js';

const SOURCES = ['hubspot', 'airtable', 'lemlist', 'brevo', 'calendly', 'internal'] as const;
const ruleBody = z.object({
  name: z.string().trim().min(3).max(120),
  source: z.enum(SOURCES),
  condition: rootConditionSchema,
  action: z.enum(['add', 'remove']).default('add'),
  targetListKey: z.string().regex(/^[a-z_]+$/),
  ttlDays: z.number().int().positive().max(3650).nullable().default(null),
  enabled: z.boolean().default(false),
});

export const extraRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  // ─── Suppression rules (internal source; external sources need their connector) ───
  const notInTarget = (listKey: string) =>
    not(sql`exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id}
      and ${suppressionEntries.listKey} = ${listKey} and ${activeSuppression})`);
  const inTarget = (listKey: string) =>
    sql`exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id}
      and ${suppressionEntries.listKey} = ${listKey} and ${activeSuppression})`;

  const ruleMatches = (cond: z.infer<typeof rootConditionSchema>, listKey: string, action: 'add' | 'remove') =>
    and(isNull(organizations.deletedAt), compileCondition(cond), action === 'add' ? notInTarget(listKey) : inTarget(listKey));

  app.get('/api/suppression/rules', { config: { auth: ALL } }, async () =>
    app.db
      .select({ r: suppressionRules, author: users.name, listLabel: suppressionLists.label })
      .from(suppressionRules)
      .leftJoin(users, eq(users.id, suppressionRules.createdBy))
      .leftJoin(suppressionLists, eq(suppressionLists.key, suppressionRules.targetListKey))
      .orderBy(desc(suppressionRules.createdAt))
      .then((rows) => rows.map((x) => ({ ...x.r, author: x.author, listLabel: x.listLabel }))),
  );

  app.post(
    '/api/suppression/rules/preview',
    { config: { auth: ALL }, schema: { body: z.object({ condition: rootConditionSchema, targetListKey: z.string().regex(/^[a-z_]+$/), action: z.enum(['add', 'remove']).default('add') }) } },
    async (req) => {
      const where = ruleMatches(req.body.condition, req.body.targetListKey, req.body.action);
      const [[count], sample] = await Promise.all([
        app.db.select({ n: sql<number>`count(*)::int` }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(where),
        app.db.select({ id: organizations.id, name: organizations.name, city: organizations.city }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(where).limit(8),
      ]);
      return { count: count?.n ?? 0, sample };
    },
  );

  app.post('/api/suppression/rules', { config: { auth: EDITORS }, schema: { body: ruleBody } }, async (req, reply) => {
    if (req.body.source !== 'internal' && req.body.enabled) {
      return reply.code(400).send({ error: 'connector', message: 'Cette source n’est pas encore connectée : la règle peut être créée mais pas activée.' });
    }
    const [rule] = await app.db.insert(suppressionRules).values({ ...req.body, createdBy: req.user!.id }).returning();
    await app.audit(req, 'rule.create', 'suppression_rule', rule!.id, null, rule);
    return rule;
  });

  app.patch(
    '/api/suppression/rules/:id',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }), body: ruleBody.partial() } },
    async (req, reply) => {
      const [before] = await app.db.select().from(suppressionRules).where(eq(suppressionRules.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Règle introuvable.' });
      if ((req.body.source ?? before.source) !== 'internal' && (req.body.enabled ?? before.enabled)) {
        return reply.code(400).send({ error: 'connector', message: 'Source non connectée : activation impossible.' });
      }
      const [after] = await app.db.update(suppressionRules).set(req.body).where(eq(suppressionRules.id, req.params.id)).returning();
      await app.audit(req, 'rule.update', 'suppression_rule', req.params.id, before, after);
      return after;
    },
  );

  app.post('/api/suppression/rules/:id/run', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [rule] = await app.db.select().from(suppressionRules).where(eq(suppressionRules.id, req.params.id));
    if (!rule) return reply.code(404).send({ error: 'not_found', message: 'Règle introuvable.' });
    if (rule.source !== 'internal') return reply.code(400).send({ error: 'connector', message: 'Source non connectée.' });
    const cond = rootConditionSchema.parse(rule.condition);
    const targets = await app.db
      .select({ id: organizations.id })
      .from(organizations)
      .leftJoin(scores, eq(scores.organizationId, organizations.id))
      .where(ruleMatches(cond, rule.targetListKey, rule.action));
    const ids = targets.map((t) => t.id);
    if (ids.length && rule.action === 'add') {
      const [list] = await app.db.select().from(suppressionLists).where(eq(suppressionLists.key, rule.targetListKey));
      const ttl = rule.ttlDays ?? list?.defaultTtlDays ?? null;
      for (let i = 0; i < ids.length; i += 500) {
        await app.db.insert(suppressionEntries).values(
          ids.slice(i, i + 500).map((organizationId) => ({
            listKey: rule.targetListKey,
            organizationId,
            reason: `Règle « ${rule.name} »`,
            source: 'rule',
            ruleId: rule.id,
            expiresAt: list?.isPermanent || !ttl ? null : new Date(Date.now() + ttl * 86_400_000),
          })),
        );
      }
    } else if (ids.length) {
      await app.db
        .update(suppressionEntries)
        .set({ removedAt: new Date(), removedReason: `Règle « ${rule.name} »` })
        .where(and(inArray(suppressionEntries.organizationId, ids), eq(suppressionEntries.listKey, rule.targetListKey), isNull(suppressionEntries.removedAt)));
    }
    await app.db.update(suppressionRules).set({ lastRunAt: new Date() }).where(eq(suppressionRules.id, rule.id));
    await app.audit(req, 'rule.run', 'suppression_rule', rule.id, null, { affected: ids.length });
    return { affected: ids.length };
  });

  // ─── Identity review ───────────────────────────────────────────────────────────
  app.get(
    '/api/identity/matches',
    { config: { auth: ALL }, schema: { querystring: z.object({ status: z.enum(['pending', 'accepted', 'rejected', 'new_org']).default('pending') }) } },
    async (req) => {
      const rows = await app.db
        .select({
          m: identityMatches,
          candidate: {
            id: organizations.id,
            name: organizations.name,
            addressLine: organizations.addressLine,
            postalCode: organizations.postalCode,
            city: organizations.city,
            finessEt: organizations.finessEt,
            siret: organizations.siret,
            phone: organizations.phone,
          },
        })
        .from(identityMatches)
        .leftJoin(organizations, eq(organizations.id, identityMatches.candidateOrgId))
        .where(eq(identityMatches.status, req.query.status))
        .orderBy(desc(identityMatches.confidence));
      const [counts] = await app.db
        .select({
          pending: sql<number>`count(*) filter (where ${identityMatches.status} = 'pending')::int`,
          decided: sql<number>`count(*) filter (where ${identityMatches.status} <> 'pending')::int`,
        })
        .from(identityMatches);
      return { counts, rows: rows.map((r) => ({ ...r.m, candidate: r.candidate })) };
    },
  );

  app.post(
    '/api/identity/matches/:id/decide',
    {
      config: { auth: EDITORS },
      schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ decision: z.enum(['accepted', 'rejected', 'new_org']), note: z.string().max(300).optional() }) },
    },
    async (req, reply) => {
      const [m] = await app.db.select().from(identityMatches).where(eq(identityMatches.id, req.params.id));
      if (!m) return reply.code(404).send({ error: 'not_found', message: 'Rapprochement introuvable.' });
      if (m.status !== 'pending') return reply.code(409).send({ error: 'decided', message: 'Déjà traité.' });
      const [after] = await app.db
        .update(identityMatches)
        .set({ status: req.body.decision, decidedBy: req.user!.id, decidedAt: new Date(), note: req.body.note ?? null })
        .where(eq(identityMatches.id, m.id))
        .returning();
      await app.audit(req, `identity.${req.body.decision}`, 'identity_match', m.id, m, after);
      return after;
    },
  );

  // ─── Map ─────────────────────────────────────────────────────────────────────
  app.get('/api/map/points', { config: { auth: ALL } }, async () =>
    app.db
      .select({
        id: organizations.id,
        name: organizations.name,
        city: organizations.city,
        department: organizations.department,
        lat: organizations.lat,
        lng: organizations.lng,
        temperature: scores.temperature,
        total: scores.total,
        excluded: scores.excluded,
        suppressed: sql<boolean>`exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id} and ${activeSuppression})`,
      })
      .from(organizations)
      .leftJoin(scores, eq(scores.organizationId, organizations.id))
      .where(and(isNull(organizations.deletedAt), ne(organizations.status, 'closed'), sql`${organizations.lat} is not null`)),
  );

  // ─── Notifications (hard triggers of the last 14 days) ────────────────────────
  app.get('/api/notifications', { config: { auth: ALL } }, async () => {
    const config = await getActiveConfig(app.db);
    const hardKeys = config.signalTypes.filter((t) => t.isHardTrigger && t.enabled).map((t) => t.key);
    const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
    if (hardKeys.length === 0) return [];
    const rows = await app.db
      .select({ id: signals.id, key: signals.signalTypeKey, at: signals.detectedAt, orgId: organizations.id, orgName: organizations.name, city: organizations.city })
      .from(signals)
      .innerJoin(organizations, eq(organizations.id, signals.organizationId))
      .where(and(inArray(signals.signalTypeKey, hardKeys), gte(signals.detectedAt, new Date(Date.now() - 14 * 86_400_000))))
      .orderBy(desc(signals.detectedAt))
      .limit(30);
    return rows.map((r) => ({ ...r, label: labels.get(r.key) ?? r.key }));
  });

  // ─── Navigation badges ────────────────────────────────────────────────────────
  app.get('/api/nav-counts', { config: { auth: ALL } }, async () => {
    const [[p], [i]] = await Promise.all([
      app.db.select({ n: sql<number>`count(*)::int` }).from(pushBatches).where(inArray(pushBatches.status, ['pending_review', 'approved'])),
      app.db.select({ n: sql<number>`count(*)::int` }).from(identityMatches).where(eq(identityMatches.status, 'pending')),
    ]);
    return { pushes: p?.n ?? 0, identity: i?.n ?? 0 };
  });

  // ─── Settings (read-only for now; edited via .env by an admin) ───────────────
  app.get('/api/settings', { config: { auth: ADMINS } }, async () => ({
    environment: env.NODE_ENV,
    lemlistDryRun: env.LEMLIST_DRY_RUN !== 'false',
    hubspotWriteDryRun: env.HUBSPOT_WRITE_DRY_RUN !== 'false',
    dailyCapPerCampaign: DAILY_CAP_PER_CAMPAIGN,
    sessionIdleHours: 12,
    sessionAbsoluteDays: 7,
    lockoutAfterFailures: 5,
    retentionYears: 3,
    identityReviewThreshold: 0.8,
  }));
};
