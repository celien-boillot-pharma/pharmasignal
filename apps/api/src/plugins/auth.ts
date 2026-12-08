import fp from 'fastify-plugin';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { appRoles, auditLog, sessions, users, type Db } from '@pg/db';
import { pageForApi, visiblePages, type PageKey, type Role } from '@pg/shared';
import { randomToken, sha256 } from '../crypto.js';

export const SESSION_COOKIE = 'pg_session';
export const SESSION_IDLE_MS = 12 * 3600_000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 3600_000;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Pages this user sees (ADR 0019): the API of a hidden page is refused. */
  pages: PageKey[];
  roleLabel: string | null;
  sessionId: string;
  csrfToken: string;
}

/** Every route MUST declare `config.auth`: 'public' or the list of allowed roles. */
export type RouteAuth = 'public' | readonly Role[];

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: RouteAuth;
  }
  interface FastifyRequest {
    user: SessionUser | null;
  }
  interface FastifyInstance {
    db: Db;
    loginRateMax: number;
    audit: (req: FastifyRequest, action: string, entity: string, entityId?: string | null, before?: unknown, after?: unknown) => Promise<void>;
    createSession: (reply: FastifyReply, userId: string, userAgent?: string) => Promise<{ csrfToken: string }>;
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const authPlugin = fp(
  async (app: FastifyInstance, opts: { webOrigin: string; secureCookies: boolean }) => {
    app.decorateRequest('user', null);

    // RBAC is enforced server-side: a route without an explicit `auth` declaration cannot be registered.
    app.addHook('onRoute', (route) => {
      if (!route.url.startsWith('/api')) return;
      if (route.config?.auth === undefined) {
        throw new Error(`Route ${route.method} ${route.url} has no config.auth declaration (RBAC is mandatory).`);
      }
    });

    app.decorate('createSession', async (reply: FastifyReply, userId: string, userAgent?: string) => {
      const token = randomToken();
      const csrfToken = randomToken(24);
      await app.db.insert(sessions).values({
        id: sha256(token),
        userId,
        csrfToken,
        expiresAt: new Date(Date.now() + SESSION_IDLE_MS),
        userAgent: userAgent?.slice(0, 300) ?? null,
      });
      reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        secure: opts.secureCookies,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_ABSOLUTE_MS / 1000,
      });
      return { csrfToken };
    });

    app.decorate('audit', async (req, action, entity, entityId = null, before = null, after = null) => {
      await app.db.insert(auditLog).values({
        actorId: req.user?.id ?? null,
        action,
        entity,
        entityId,
        before: before ?? null,
        after: after ?? null,
        ip: req.ip,
      });
    });

    app.addHook('preHandler', async (req, reply) => {
      const auth = req.routeOptions.config?.auth;
      if (!req.url.startsWith('/api') || auth === undefined) return;

      const token = req.cookies[SESSION_COOKIE];
      if (token) {
        const now = new Date();
        const [row] = await app.db
          .select({ s: sessions, u: users, r: { label: appRoles.label, pages: appRoles.pages } })
          .from(sessions)
          .innerJoin(users, eq(users.id, sessions.userId))
          .leftJoin(appRoles, eq(appRoles.id, users.roleId))
          .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, now)))
          .limit(1);
        const absoluteOk = row && now.getTime() - row.s.createdAt.getTime() < SESSION_ABSOLUTE_MS;
        if (row && absoluteOk && row.u.isActive) {
          req.user = { id: row.u.id, email: row.u.email, name: row.u.name, role: row.u.role, pages: visiblePages(row.u.role, row.r?.pages, row.u.hiddenPages), roleLabel: row.r?.label ?? null, sessionId: row.s.id, csrfToken: row.s.csrfToken };
          if (now.getTime() - row.s.lastSeenAt.getTime() > 5 * 60_000) {
            await app.db
              .update(sessions)
              .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_IDLE_MS) })
              .where(eq(sessions.id, row.s.id));
          }
        }
      }

      if (auth === 'public') return;
      if (!req.user) return reply.code(401).send({ error: 'unauthenticated', message: 'Connexion requise.' });
      if (!auth.includes(req.user.role)) return reply.code(403).send({ error: 'forbidden', message: 'Droits insuffisants.' });
      const page = pageForApi(req.url);
      if (page && !req.user.pages.includes(page)) return reply.code(403).send({ error: 'page_hidden', message: 'Cette page n’est pas accessible avec votre rôle.' });

      // CSRF: SameSite=Lax cookie + Origin check + double-submit token on every mutating request.
      if (MUTATING.has(req.method)) {
        const origin = req.headers.origin;
        if (origin && origin !== opts.webOrigin) return reply.code(403).send({ error: 'csrf', message: 'Origine refusée.' });
        if (req.headers['x-csrf-token'] !== req.user.csrfToken) {
          return reply.code(403).send({ error: 'csrf', message: 'Jeton CSRF invalide.' });
        }
      }
    });
  },
  { name: 'auth' },
);
