import { hash } from '@node-rs/argon2';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  auditLog,
  organizations,
  sessions,
  suppressionEntries,
  suppressionLists,
  users,
} from '@pg/db';
import { ROLES } from '@pg/shared';
import type { Env } from '../env.js';
import { passwordSchema } from './auth.js';
import { ADMINS, ALL, EDITORS } from './roles.js';

const activeEntry = sql`(${suppressionEntries.removedAt} is null and (${suppressionEntries.expiresAt} is null or ${suppressionEntries.expiresAt} > now()))`;

export const adminRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app) => {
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

  // ─── Demo data (600 fictitious pharmacies from the seed) ───────────────────────
  app.get('/api/admin/demo-data', { config: { auth: ADMINS } }, async () => {
    const r = await app.db.execute<{ orgs: number; real: number }>(
      sql`select count(*) filter (where is_demo)::int as orgs, count(*) filter (where not is_demo)::int as real from organizations where deleted_at is null`,
    );
    return r.rows[0] ?? { orgs: 0, real: 0 };
  });

  /** Irreversible: deletes the demo pharmacies and everything attached to them. Real (FINESS) data is untouched. */
  app.delete('/api/admin/demo-data', { config: { auth: ADMINS }, schema: { body: z.object({ confirm: z.literal('SUPPRIMER') }) } }, async (req) => {
    const counts = await app.db.transaction(async (tx) => {
      const demo = sql`(select id from organizations where is_demo)`;
      const demoContacts = sql`(select id from contacts where organization_id in ${demo})`;
      const del = async (q: ReturnType<typeof sql>) => (await tx.execute(q)).rowCount ?? 0;
      // Only the batches this purge empties are removed: a real batch that happens to be empty stays.
      const batchIds = sql`(select distinct batch_id from push_items where contact_id in ${demoContacts})`;
      await del(sql`create temp table demo_batches on commit drop as ${batchIds}`);
      await del(sql`delete from scenario_events where organization_id in ${demo} or contact_id in ${demoContacts} or batch_id in (select batch_id from demo_batches)`);
      await del(sql`delete from enrichments where organization_id in ${demo} or contact_id in ${demoContacts}`);
      const pushItemsN = await del(sql`delete from push_items where contact_id in ${demoContacts}`);
      await del(sql`delete from push_batches b where b.id in (select batch_id from demo_batches) and not exists (select 1 from push_items i where i.batch_id = b.id)`);
      await del(sql`delete from list_memberships where organization_id in ${demo} or contact_id in ${demoContacts}`);
      // Rows that may hold real data (meetings, growth, cross-sell) are only unlinked, never deleted.
      await del(sql`update meetings set organization_id = null where organization_id in ${demo}`);
      await del(sql`update growth_meetings set organization_id = null where organization_id in ${demo}`);
      await del(sql`update crosssell_accounts set organization_id = null where organization_id in ${demo}`);
      const signalsN = await del(sql`delete from signals where organization_id in ${demo} or contact_id in ${demoContacts}`);
      await del(sql`delete from score_history where organization_id in ${demo}`);
      await del(sql`delete from scores where organization_id in ${demo}`);
      const suppN = await del(sql`delete from suppression_entries where organization_id in ${demo} or contact_id in ${demoContacts}`);
      await del(sql`update identity_matches set candidate_org_id = null where candidate_org_id in ${demo}`);
      await del(sql`delete from field_provenance where entity_id in ${demo} or entity_id in ${demoContacts}`);
      const contactsN = await del(sql`delete from contacts where organization_id in ${demo}`);
      const orgsN = await del(sql`delete from organizations where is_demo`);
      return { organizations: orgsN, contacts: contactsN, signals: signalsN, suppressions: suppN, pushItems: pushItemsN };
    });
    await app.audit(req, 'demo.purge', 'organization', 'demo', null, counts);
    return counts;
  });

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
        body: z.object({ role: z.enum(ROLES).optional(), isActive: z.boolean().optional(), unlock: z.boolean().optional(), password: passwordSchema.optional() }),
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
          ...(req.body.unlock || req.body.password ? { failedLoginCount: 0, lockedUntil: null } : {}),
          // Admin reset (§11): new hash; every open session of that user is closed below.
          ...(req.body.password ? { passwordHash: await hash(req.body.password, { algorithm: 2 }) } : {}),
        })
        .where(eq(users.id, req.params.id))
        .returning(publicUser);
      if (req.body.isActive === false || req.body.role || req.body.password) await app.db.delete(sessions).where(eq(sessions.userId, req.params.id));
      // The password itself is never logged: only the fact that it was reset.
      await app.audit(req, req.body.password ? 'user.password_reset' : 'user.update', 'user', req.params.id, before, after);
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
