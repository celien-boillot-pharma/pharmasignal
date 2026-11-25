import { hash } from '@node-rs/argon2';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  auditLog,
  connectors,
  credentials,
  organizations,
  sessions,
  suppressionEntries,
  suppressionLists,
  syncRuns,
  users,
} from '@pg/db';
import { ROLES } from '@pg/shared';
import { encryptSecret } from '../crypto.js';
import type { Env } from '../env.js';
import { passwordSchema } from './auth.js';
import { ADMINS, ALL, EDITORS } from './roles.js';

const activeEntry = sql`(${suppressionEntries.removedAt} is null and (${suppressionEntries.expiresAt} is null or ${suppressionEntries.expiresAt} > now()))`;

export const adminRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  // ─── Blacklists ──────────────────────────────────────────────────────────────
  app.get('/api/suppression/lists', { config: { auth: ALL } }, async () => {
    const counts = await app.db
      .select({ key: suppressionEntries.listKey, n: sql<number>`count(*)::int` })
      .from(suppressionEntries)
      .where(activeEntry)
      .groupBy(suppressionEntries.listKey);
    const byKey = new Map(counts.map((c) => [c.key, c.n]));
    const lists = await app.db.select().from(suppressionLists).orderBy(suppressionLists.label);
    return lists.map((l) => ({ ...l, activeCount: byKey.get(l.key) ?? 0 }));
  });

  app.get(
    '/api/suppression/entries',
    {
      config: { auth: ALL },
      schema: {
        querystring: z.object({
          list: z.string().regex(/^[a-z_]+$/).optional(),
          q: z.string().max(100).optional(),
          includeInactive: z.coerce.boolean().default(false),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(10).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { list, q, includeInactive, page, pageSize } = req.query;
      const like = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;
      const filter = and(
        list ? eq(suppressionEntries.listKey, list) : undefined,
        includeInactive ? undefined : activeEntry,
        like ? or(ilike(organizations.name, like), ilike(organizations.city, like), ilike(suppressionEntries.email, like)) : undefined,
      );
      const [rows, [count]] = await Promise.all([
        app.db
          .select({
            id: suppressionEntries.id,
            listKey: suppressionEntries.listKey,
            reason: suppressionEntries.reason,
            source: suppressionEntries.source,
            addedAt: suppressionEntries.addedAt,
            expiresAt: suppressionEntries.expiresAt,
            removedAt: suppressionEntries.removedAt,
            email: suppressionEntries.email,
            organizationId: suppressionEntries.organizationId,
            organizationName: organizations.name,
            city: organizations.city,
          })
          .from(suppressionEntries)
          .leftJoin(organizations, eq(organizations.id, suppressionEntries.organizationId))
          .where(filter)
          .orderBy(desc(suppressionEntries.addedAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        app.db
          .select({ n: sql<number>`count(*)::int` })
          .from(suppressionEntries)
          .leftJoin(organizations, eq(organizations.id, suppressionEntries.organizationId))
          .where(filter),
      ]);
      return { total: count?.n ?? 0, page, pageSize, rows };
    },
  );

  app.post(
    '/api/suppression/entries',
    {
      config: { auth: EDITORS },
      schema: {
        body: z.object({
          organizationId: z.string().uuid(),
          listKey: z.string().regex(/^[a-z_]+$/),
          reason: z.string().trim().min(3).max(500),
          ttlDays: z.number().int().positive().max(3650).nullable().default(null),
        }),
      },
    },
    async (req, reply) => {
      const { organizationId, listKey, reason, ttlDays } = req.body;
      const [list] = await app.db.select().from(suppressionLists).where(eq(suppressionLists.key, listKey));
      if (!list) return reply.code(400).send({ error: 'bad_list', message: 'Liste inconnue.' });
      const days = ttlDays ?? list.defaultTtlDays;
      const [entry] = await app.db
        .insert(suppressionEntries)
        .values({
          listKey,
          organizationId,
          reason,
          source: 'manual',
          addedBy: req.user!.id,
          expiresAt: list.isPermanent || !days ? null : new Date(Date.now() + days * 86_400_000),
        })
        .returning();
      await app.audit(req, 'suppression.add', 'suppression_entry', entry?.id, null, entry);
      return entry;
    },
  );

  app.delete(
    '/api/suppression/entries/:id',
    {
      config: { auth: EDITORS },
      schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ reason: z.string().trim().min(3).max(500) }) },
    },
    async (req, reply) => {
      const [before] = await app.db.select().from(suppressionEntries).where(eq(suppressionEntries.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Entrée introuvable.' });
      const [list] = await app.db.select().from(suppressionLists).where(eq(suppressionLists.key, before.listKey));
      if (list?.isPermanent && req.user!.role !== 'admin') {
        return reply.code(403).send({ error: 'forbidden', message: 'Seul un admin peut retirer une entrée d’une liste permanente.' });
      }
      const [after] = await app.db
        .update(suppressionEntries)
        .set({ removedAt: new Date(), removedReason: req.body.reason })
        .where(and(eq(suppressionEntries.id, req.params.id), isNull(suppressionEntries.removedAt)))
        .returning();
      await app.audit(req, 'suppression.remove', 'suppression_entry', req.params.id, before, after);
      return { ok: true };
    },
  );

  // ─── Connectors & secrets ────────────────────────────────────────────────────
  app.get('/api/connectors', { config: { auth: ALL } }, async (req) => {
    const rows = await app.db.select().from(connectors).orderBy(connectors.label);
    const creds = await app.db.select({ key: credentials.key, last4: credentials.last4, updatedAt: credentials.updatedAt }).from(credentials);
    const credByKey = new Map(creds.map((c) => [c.key, c]));
    const lastRuns = await app.db
      .selectDistinctOn([syncRuns.connectorKey], { key: syncRuns.connectorKey, status: syncRuns.status, finishedAt: syncRuns.finishedAt, readCount: syncRuns.readCount })
      .from(syncRuns)
      .orderBy(syncRuns.connectorKey, desc(syncRuns.startedAt));
    const runByKey = new Map(lastRuns.map((r) => [r.key, r]));
    const isAdmin = req.user!.role === 'admin';
    return rows.map((c) => ({
      ...c,
      cursor: undefined,
      secret: credByKey.has(c.key) ? { configured: true, last4: isAdmin ? credByKey.get(c.key)?.last4 : undefined } : { configured: false },
      lastRun: runByKey.get(c.key) ?? null,
    }));
  });

  app.put(
    '/api/connectors/:key/secret',
    {
      config: { auth: ADMINS },
      schema: { params: z.object({ key: z.string().regex(/^[a-z_]+$/) }), body: z.object({ value: z.string().min(8).max(4000) }) },
    },
    async (req, reply) => {
      const [c] = await app.db.select().from(connectors).where(eq(connectors.key, req.params.key));
      if (!c) return reply.code(404).send({ error: 'not_found', message: 'Connecteur inconnu.' });
      const enc = encryptSecret(req.body.value, env.MASTER_KEY, env.MASTER_KEY_ID);
      await app.db
        .insert(credentials)
        .values({ key: c.key, ...enc, updatedBy: req.user!.id })
        .onConflictDoUpdate({ target: credentials.key, set: { ...enc, updatedBy: req.user!.id, updatedAt: new Date() } });
      await app.audit(req, 'secret.set', 'credential', c.key, null, { last4: enc.last4 });
      return { configured: true, last4: enc.last4 };
    },
  );

  // ─── Users & audit ───────────────────────────────────────────────────────────
  const publicUser = {
    id: users.id,
    email: users.email,
    name: users.name,
    role: users.role,
    isActive: users.isActive,
    lastLoginAt: users.lastLoginAt,
    lockedUntil: users.lockedUntil,
    createdAt: users.createdAt,
  };

  app.get('/api/admin/users', { config: { auth: ADMINS } }, async () =>
    app.db.select(publicUser).from(users).orderBy(users.createdAt),
  );

  app.post(
    '/api/admin/users',
    {
      config: { auth: ADMINS },
      schema: {
        body: z.object({
          email: z.string().email().max(200),
          name: z.string().trim().min(1).max(100),
          role: z.enum(ROLES),
          password: passwordSchema,
        }),
      },
    },
    async (req, reply) => {
      const email = req.body.email.trim().toLowerCase();
      const [exists] = await app.db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email));
      if (exists) return reply.code(409).send({ error: 'exists', message: 'Un utilisateur existe déjà avec cet email.' });
      const [u] = await app.db
        .insert(users)
        .values({ email, name: req.body.name, role: req.body.role, passwordHash: await hash(req.body.password, { algorithm: 2 }) })
        .returning(publicUser);
      await app.audit(req, 'user.create', 'user', u?.id, null, { email, role: req.body.role });
      return u;
    },
  );

  app.patch(
    '/api/admin/users/:id',
    {
      config: { auth: ADMINS },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ role: z.enum(ROLES).optional(), isActive: z.boolean().optional(), unlock: z.boolean().optional() }),
      },
    },
    async (req, reply) => {
      if (req.params.id === req.user!.id && (req.body.role !== undefined && req.body.role !== 'admin' || req.body.isActive === false)) {
        return reply.code(400).send({ error: 'self', message: 'Vous ne pouvez pas retirer vos propres droits admin.' });
      }
      const [before] = await app.db.select(publicUser).from(users).where(eq(users.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Utilisateur introuvable.' });
      const [after] = await app.db
        .update(users)
        .set({
          ...(req.body.role ? { role: req.body.role } : {}),
          ...(req.body.isActive !== undefined ? { isActive: req.body.isActive } : {}),
          ...(req.body.unlock ? { failedLoginCount: 0, lockedUntil: null } : {}),
        })
        .where(eq(users.id, req.params.id))
        .returning(publicUser);
      if (req.body.isActive === false || req.body.role) await app.db.delete(sessions).where(eq(sessions.userId, req.params.id));
      await app.audit(req, 'user.update', 'user', req.params.id, before, after);
      return after;
    },
  );

  app.get(
    '/api/admin/audit',
    {
      config: { auth: ADMINS },
      schema: { querystring: z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(10).max(200).default(50) }) },
    },
    async (req) => {
      const { page, pageSize } = req.query;
      const rows = await app.db
        .select({
          id: auditLog.id,
          action: auditLog.action,
          entity: auditLog.entity,
          entityId: auditLog.entityId,
          createdAt: auditLog.createdAt,
          actor: users.email,
          ip: auditLog.ip,
        })
        .from(auditLog)
        .leftJoin(users, eq(users.id, auditLog.actorId))
        .orderBy(desc(auditLog.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { page, pageSize, rows };
    },
  );
};
