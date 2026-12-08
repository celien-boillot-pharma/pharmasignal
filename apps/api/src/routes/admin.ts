import { hash } from '@node-rs/argon2';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  appRoles,
  auditLog,
  organizations,
  sessions,
  suppressionEntries,
  suppressionLists,
  users,
} from '@pg/db';
import { PAGE_KEYS, ROLES, type PageKey, type Role } from '@pg/shared';

/** Pages hidden for one user on top of their role (ADR 0019). */
const hiddenPagesSchema = z.array(z.enum(PAGE_KEYS as [PageKey, ...PageKey[]])).max(PAGE_KEYS.length);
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
    roleId: users.roleId,
    hiddenPages: users.hiddenPages,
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

  // ─── Custom roles (ADR 0019) ─────────────────────────────────────────────────
  /** The role to give a user: an explicit custom role, else the built-in role of the given level. */
  const resolveRole = async (roleId?: string, level?: Role) => {
    const [r] = await app.db
      .select({ id: appRoles.id, label: appRoles.label, level: appRoles.level })
      .from(appRoles)
      .where(roleId ? eq(appRoles.id, roleId) : and(eq(appRoles.isSystem, true), eq(appRoles.level, level!)))
      .limit(1);
    return r ?? null;
  };
  const roleBody = z.object({
    label: z.string().trim().min(1).max(60),
    description: z.string().trim().max(300).nullable().optional(),
    level: z.enum(ROLES),
    pages: z.array(z.enum(PAGE_KEYS as [PageKey, ...PageKey[]])).max(PAGE_KEYS.length),
  });
  const activeAdmins = async (tx: Pick<typeof app.db, 'select'>) =>
    (await tx.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.role, 'admin'), eq(users.isActive, true))))[0]?.n ?? 0;

  app.get('/api/admin/roles', { config: { auth: ADMINS } }, async () =>
    app.db
      .select({
        id: appRoles.id,
        label: appRoles.label,
        description: appRoles.description,
        level: appRoles.level,
        pages: appRoles.pages,
        isSystem: appRoles.isSystem,
        // Written out in full: inside a sub-select drizzle would print the bare column name.
        userCount: sql<number>`(select count(*)::int from users u where u.role_id = "app_roles"."id" and u.is_active)`,
      })
      .from(appRoles)
      .orderBy(sql`${appRoles.isSystem} desc`, appRoles.label),
  );

  app.post('/api/admin/roles', { config: { auth: ADMINS }, schema: { body: roleBody } }, async (req, reply) => {
    const [dup] = await app.db.select({ id: appRoles.id }).from(appRoles).where(eq(sql`lower(${appRoles.label})`, req.body.label.toLowerCase()));
    if (dup) return reply.code(409).send({ error: 'exists', message: 'Un rôle porte déjà ce nom.' });
    const [r] = await app.db.insert(appRoles).values({ ...req.body, description: req.body.description ?? null }).returning();
    await app.audit(req, 'role.create', 'role', r?.id, null, r);
    return r;
  });

  app.patch(
    '/api/admin/roles/:id',
    { config: { auth: ADMINS }, schema: { params: z.object({ id: z.string().uuid() }), body: roleBody.partial() } },
    async (req, reply) => {
      const [before] = await app.db.select().from(appRoles).where(eq(appRoles.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Rôle introuvable.' });
      if (before.isSystem && req.body.level && req.body.level !== before.level) {
        return reply.code(400).send({ error: 'system', message: 'Le niveau d’un rôle de base ne se change pas : créez plutôt un nouveau rôle.' });
      }
      if (req.body.label && req.body.label.toLowerCase() !== before.label.toLowerCase()) {
        const [dup] = await app.db.select({ id: appRoles.id }).from(appRoles).where(eq(sql`lower(${appRoles.label})`, req.body.label.toLowerCase()));
        if (dup) return reply.code(409).send({ error: 'exists', message: 'Un rôle porte déjà ce nom.' });
      }
      const result = await app.db.transaction(async (tx) => {
        const [after] = await tx.update(appRoles).set({ ...req.body, updatedAt: new Date() }).where(eq(appRoles.id, req.params.id)).returning();
        if (req.body.level && req.body.level !== before.level) {
          // The level is copied on each user: change theirs, close their sessions, and never leave the tool without an admin.
          const moved = await tx.update(users).set({ role: req.body.level }).where(eq(users.roleId, req.params.id)).returning({ id: users.id });
          if ((await activeAdmins(tx)) === 0) throw Object.assign(new Error('last_admin'), { statusCode: 400 });
          for (const u of moved) await tx.delete(sessions).where(eq(sessions.userId, u.id));
        }
        return after;
      }).catch((e: Error) => (e.message === 'last_admin' ? null : Promise.reject(e)));
      if (!result) return reply.code(400).send({ error: 'last_admin', message: 'Il doit rester au moins un administrateur actif.' });
      await app.audit(req, 'role.update', 'role', req.params.id, before, result);
      return result;
    },
  );

  app.delete('/api/admin/roles/:id', { config: { auth: ADMINS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [before] = await app.db.select().from(appRoles).where(eq(appRoles.id, req.params.id));
    if (!before) return reply.code(404).send({ error: 'not_found', message: 'Rôle introuvable.' });
    if (before.isSystem) return reply.code(400).send({ error: 'system', message: 'Les rôles de base ne peuvent pas être supprimés.' });
    const [used] = await app.db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.roleId, req.params.id));
    if (used && used.n > 0) return reply.code(409).send({ error: 'in_use', message: `Ce rôle est encore attribué à ${used.n} utilisateur(s).` });
    await app.db.delete(appRoles).where(eq(appRoles.id, req.params.id));
    await app.audit(req, 'role.delete', 'role', req.params.id, before, null);
    return { ok: true };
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
          /** Custom role (ADR 0019); `role` alone picks the built-in role of that level. */
          roleId: z.string().uuid().optional(),
          role: z.enum(ROLES).optional(),
          hiddenPages: hiddenPagesSchema.optional(),
          password: passwordSchema,
        }).refine((b) => b.roleId || b.role, { message: 'Choisissez un rôle.' }),
      },
    },
    async (req, reply) => {
      const email = req.body.email.trim().toLowerCase();
      const [exists] = await app.db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email));
      if (exists) return reply.code(409).send({ error: 'exists', message: 'Un utilisateur existe déjà avec cet email.' });
      const r = await resolveRole(req.body.roleId, req.body.role);
      if (!r) return reply.code(400).send({ error: 'role', message: 'Rôle introuvable.' });
      const [u] = await app.db
        .insert(users)
        .values({ email, name: req.body.name, role: r.level, roleId: r.id, hiddenPages: req.body.hiddenPages ?? [], passwordHash: await hash(req.body.password, { algorithm: 2 }) })
        .returning(publicUser);
      await app.audit(req, 'user.create', 'user', u?.id, null, { email, role: r.label, hiddenPages: req.body.hiddenPages ?? [] });
      return u;
    },
  );

  app.patch(
    '/api/admin/users/:id',
    {
      config: { auth: ADMINS },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          roleId: z.string().uuid().optional(),
          role: z.enum(ROLES).optional(),
          hiddenPages: hiddenPagesSchema.optional(),
          isActive: z.boolean().optional(),
          unlock: z.boolean().optional(),
          password: passwordSchema.optional(),
        }),
      },
    },
    async (req, reply) => {
      const r = req.body.roleId || req.body.role ? await resolveRole(req.body.roleId, req.body.role) : null;
      if ((req.body.roleId || req.body.role) && !r) return reply.code(400).send({ error: 'role', message: 'Rôle introuvable.' });
      if (req.params.id === req.user!.id && ((r && r.level !== 'admin') || req.body.isActive === false)) {
        return reply.code(400).send({ error: 'self', message: 'Vous ne pouvez pas retirer vos propres droits admin.' });
      }
      const [before] = await app.db.select(publicUser).from(users).where(eq(users.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Utilisateur introuvable.' });
      const levelChanged = !!r && r.level !== before.role;
      const [after] = await app.db
        .update(users)
        .set({
          ...(r ? { role: r.level, roleId: r.id } : {}),
          ...(req.body.hiddenPages ? { hiddenPages: req.body.hiddenPages } : {}),
          ...(req.body.isActive !== undefined ? { isActive: req.body.isActive } : {}),
          ...(req.body.unlock || req.body.password ? { failedLoginCount: 0, lockedUntil: null } : {}),
          // Admin reset (§11): new hash; every open session of that user is closed below.
          ...(req.body.password ? { passwordHash: await hash(req.body.password, { algorithm: 2 }) } : {}),
        })
        .where(eq(users.id, req.params.id))
        .returning(publicUser);
      // Pages are re-read on every request; only a change of level, a deactivation or a new password closes the sessions.
      if (req.body.isActive === false || levelChanged || req.body.password) await app.db.delete(sessions).where(eq(sessions.userId, req.params.id));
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
