import { hash, verify } from '@node-rs/argon2';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { appRoles, sessions, users } from '@pg/db';
import { PAGE_KEYS, ROLES, visiblePages } from '@pg/shared';
import { SESSION_COOKIE } from '../plugins/auth.js';
import { ALL } from './roles.js';

const LOCK_AFTER = 5;
const BASE_LOCK_MS = 15 * 60_000;
const MAX_LOCK_MS = 24 * 3600_000;
// Verifying against a dummy hash keeps timing similar whether or not the email exists.
const DUMMY_HASH = await hash('dummy-password-for-timing', { algorithm: 2 });

export const passwordSchema = z
  .string()
  .min(12, '12 caractères minimum')
  .max(200)
  .refine((p) => /[a-z]/i.test(p) && /\d/.test(p), 'Au moins une lettre et un chiffre');

const errorSchema = z.object({ error: z.string(), message: z.string() });

const meSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.enum(ROLES),
  /** Pages this user sees (ADR 0019). */
  pages: z.array(z.enum(PAGE_KEYS as [string, ...string[]])),
  roleLabel: z.string().nullable(),
  csrfToken: z.string(),
});

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/api/auth/login',
    {
      config: { auth: 'public', rateLimit: { max: app.loginRateMax, timeWindow: '1 minute' } },
      schema: {
        body: z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }),
        response: { 200: meSchema, 401: errorSchema, 429: errorSchema },
      },
    },
    async (req, reply) => {
      const email = req.body.email.trim().toLowerCase();
      const [user] = await app.db.select().from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
      const now = Date.now();

      if (user?.lockedUntil && user.lockedUntil.getTime() > now) {
        await verify(DUMMY_HASH, req.body.password).catch(() => false);
        return reply.code(429).send({ error: 'locked', message: 'Compte temporairement verrouillé. Réessayez plus tard.' });
      }
      const ok = await verify(user?.passwordHash ?? DUMMY_HASH, req.body.password).catch(() => false);
      if (!user || !ok || !user.isActive) {
        if (user) {
          const count = user.failedLoginCount + 1;
          const lockedUntil = count >= LOCK_AFTER ? new Date(now + Math.min(BASE_LOCK_MS * 2 ** (count - LOCK_AFTER), MAX_LOCK_MS)) : null;
          await app.db.update(users).set({ failedLoginCount: count, lockedUntil }).where(eq(users.id, user.id));
        }
        return reply.code(401).send({ error: 'invalid_credentials', message: 'Email ou mot de passe incorrect.' });
      }

      await app.db.update(users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, user.id));
      const { csrfToken } = await app.createSession(reply, user.id, req.headers['user-agent']);
      const [r] = user.roleId ? await app.db.select({ label: appRoles.label, pages: appRoles.pages }).from(appRoles).where(eq(appRoles.id, user.roleId)) : [];
      const pages = visiblePages(user.role, r?.pages, user.hiddenPages);
      req.user = { id: user.id, email: user.email, name: user.name, role: user.role, pages, roleLabel: r?.label ?? null, sessionId: '', csrfToken };
      await app.audit(req, 'login', 'user', user.id);
      return { id: user.id, email: user.email, name: user.name, role: user.role, pages, roleLabel: r?.label ?? null, csrfToken };
    },
  );

  app.post('/api/auth/logout', { config: { auth: ALL } }, async (req, reply) => {
    if (req.user) await app.db.delete(sessions).where(eq(sessions.id, req.user.sessionId));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  /** Change one's own password (§11): the current one is required; other sessions are closed. */
  app.post(
    '/api/auth/password',
    {
      config: { auth: ALL, rateLimit: { max: 5, timeWindow: '15 minutes' } },
      schema: { body: z.object({ current: z.string().min(1).max(200), next: passwordSchema }), response: { 200: z.object({ ok: z.literal(true) }), 400: errorSchema } },
    },
    async (req, reply) => {
      const me = req.user!;
      const [user] = await app.db.select().from(users).where(eq(users.id, me.id)).limit(1);
      const ok = await verify(user?.passwordHash ?? DUMMY_HASH, req.body.current).catch(() => false);
      if (!user || !ok) return reply.code(400).send({ error: 'invalid_current', message: 'Mot de passe actuel incorrect.' });
      if (req.body.current === req.body.next) return reply.code(400).send({ error: 'same', message: 'Le nouveau mot de passe doit être différent de l’actuel.' });
      await app.db.update(users).set({ passwordHash: await hash(req.body.next, { algorithm: 2 }), failedLoginCount: 0, lockedUntil: null }).where(eq(users.id, me.id));
      await app.db.delete(sessions).where(and(eq(sessions.userId, me.id), ne(sessions.id, me.sessionId)));
      await app.audit(req, 'user.password_change', 'user', me.id);
      return { ok: true as const };
    },
  );

  app.get('/api/auth/me', { config: { auth: ALL }, schema: { response: { 200: meSchema } } }, async (req) => {
    const u = req.user!;
    return { id: u.id, email: u.email, name: u.name, role: u.role, pages: u.pages, roleLabel: u.roleLabel, csrfToken: u.csrfToken };
  });
};
