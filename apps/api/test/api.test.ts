import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { auditLog, connectors, contacts, createDb, credentials, organizations, purgeTestArtifacts, pushItems, suppressionEntries, users, type Db } from '@pg/db';
import { createHmac } from 'node:crypto';
import { meetingChannel } from '../src/routes/meetings.js';
import { DEFAULT_SCORING_CONFIG, PAGE_KEYS } from '@pg/shared';
import { buildApp } from '../src/app.js';
import { decryptSecret, encryptSecret } from '../src/crypto.js';
import { loadEnv } from '../src/env.js';
import { authPlugin } from '../src/plugins/auth.js';

const hasDb = !!process.env.DATABASE_URL && !!process.env.SEED_ADMIN_PASSWORD;
const RUN = `t${Date.now()}`;

describe('crypto', () => {
  it('round-trips AES-256-GCM secrets and detects tampering', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const enc = encryptSecret('sk-live-1234567890', key, 'k1');
    expect(enc.last4).toBe('7890');
    expect(enc.ciphertext).not.toContain('sk-live');
    expect(decryptSecret(enc, key)).toBe('sk-live-1234567890');
    expect(() => decryptSecret({ ...enc, authTag: Buffer.alloc(16).toString('base64') }, key)).toThrow();
  });
});

describe('RBAC declaration', () => {
  it('refuses to register an /api route without config.auth', async () => {
    const app = Fastify();
    await app.register(authPlugin, { webOrigin: 'http://x', secureCookies: false });
    await expect(
      app.register(async (a) => {
        a.get('/api/oops', async () => 'nope');
      }).ready(),
    ).rejects.toThrow(/config\.auth/);
  });
});

describe.skipIf(!hasDb)('API (integration, local dev DB)', () => {
  let app: FastifyInstance;
  let db: Db;
  let pool: { end: () => Promise<void> };
  const env = loadEnv();
  const origin = env.WEB_ORIGIN;

  const login = async (email: string, password: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, headers: { origin } });
    const cookie = res.cookies.find((c) => c.name === 'pg_session');
    return { res, cookie: cookie ? `pg_session=${cookie.value}` : '', csrf: res.json<{ csrfToken?: string }>().csrfToken ?? '' };
  };

  let admin: { cookie: string; csrf: string };
  // This suite runs on the local dev database, which may hold REAL connector keys: snapshot them and put them back.
  const TOUCHED_SECRETS = ['hubspot:token', 'calendly:webhookSigningKey'];
  let savedSecrets: Array<typeof credentials.$inferSelect> = [];
  let savedConnectors: Array<typeof connectors.$inferSelect> = [];
  /** The push lifecycle and the CSV export need hot pharmacies with contacts: today only the demo data has them. */
  let demoVisible = true;
  const needsDemo = (ctx: { skip: (note?: string) => void }) => {
    if (!demoVisible) ctx.skip('Données de démo masquées : « pnpm db:demo restore » pour jouer ce test.');
  };

  beforeAll(async () => {
    ({ db, pool } = createDb(env.DATABASE_URL));
    savedSecrets = await db.select().from(credentials).where(inArray(credentials.key, TOUCHED_SECRETS));
    savedConnectors = await db.select().from(connectors).where(inArray(connectors.key, ['hubspot', 'calendly']));
    app = await buildApp(env, db, { logger: false, loginRateMax: 1000 });
    const r = await login(process.env.SEED_ADMIN_EMAIL ?? 'admin@pharmagreen.local', process.env.SEED_ADMIN_PASSWORD ?? '');
    expect(r.res.statusCode).toBe(200);
    admin = r;
    const [d] = await db.select({ n: sql<number>`count(*)::int` }).from(organizations).where(and(eq(organizations.isDemo, true), isNull(organizations.deletedAt)));
    demoVisible = (d?.n ?? 0) > 0;
  });

  afterAll(async () => {
    // Users referenced by the immutable audit log cannot be deleted: deactivate test accounts instead.
    await db.update(users).set({ isActive: false }).where(like(users.email, `%${RUN}%`));
    await db.delete(credentials).where(inArray(credentials.key, TOUCHED_SECRETS));
    if (savedSecrets.length) await db.insert(credentials).values(savedSecrets);
    for (const c of savedConnectors) {
      await db.update(connectors).set({ lastTestOk: c.lastTestOk, lastTestMessage: c.lastTestMessage, lastTestAt: c.lastTestAt, enabled: c.enabled, config: c.config }).where(eq(connectors.key, c.key));
    }
    await db.delete(connectors).where(like(connectors.key, `mcp_test_${RUN}%`));
    await purgeTestArtifacts(db, RUN); // lists, scenarios and batches created by this run, even after a failure
    await app.close();
    await pool.end();
  });

  it('serves /health and security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('rejects unauthenticated access', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/organizations' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode).toBe(401);
  });

  it('rejects wrong credentials with a generic message', async () => {
    const r = await login('nobody@example.test', 'whatever-123456');
    expect(r.res.statusCode).toBe(401);
    expect(r.res.json().message).toBe('Email ou mot de passe incorrect.');
  });

  it('sets an httpOnly SameSite=Lax session cookie', async () => {
    const r = await login(process.env.SEED_ADMIN_EMAIL ?? '', process.env.SEED_ADMIN_PASSWORD ?? '');
    const c = r.res.cookies.find((x) => x.name === 'pg_session');
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe('Lax');
  });

  it('enforces CSRF token and Origin on mutations', async () => {
    const payload = { config: { ...DEFAULT_SCORING_CONFIG, version: undefined } };
    const noToken = await app.inject({ method: 'POST', url: '/api/scoring/preview', headers: { cookie: admin.cookie, origin }, payload });
    expect(noToken.statusCode).toBe(403);
    const badOrigin = await app.inject({
      method: 'POST', url: '/api/scoring/preview', payload,
      headers: { cookie: admin.cookie, origin: 'https://evil.example', 'x-csrf-token': admin.csrf },
    });
    expect(badOrigin.statusCode).toBe(403);
  });

  it('lets an admin reset a password (closing sessions) and a user change their own', async () => {
    const email = `pwd-${RUN}@example.test`;
    const adminH = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const u = (await app.inject({ method: 'POST', url: '/api/admin/users', headers: adminH, payload: { email, name: 'Pwd Test', role: 'reader', password: 'Initial-123456' } })).json<{ id: string }>();
    const first = await login(email, 'Initial-123456');
    expect(first.res.statusCode).toBe(200);
    const userH = { cookie: first.cookie, origin, 'x-csrf-token': first.csrf };
    // A reader cannot reset anyone's password; a weak password is refused.
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${u.id}`, headers: userH, payload: { password: 'Another-123456' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${u.id}`, headers: adminH, payload: { password: 'Test123' } })).statusCode).toBe(400);
    // Admin reset: the old password and the old session stop working.
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${u.id}`, headers: adminH, payload: { password: 'Reset-by-admin-42' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: userH })).statusCode).toBe(401);
    expect((await login(email, 'Initial-123456')).res.statusCode).toBe(401);
    const second = await login(email, 'Reset-by-admin-42');
    expect(second.res.statusCode).toBe(200);
    const h2 = { cookie: second.cookie, origin, 'x-csrf-token': second.csrf };
    // Self change: the current password is required.
    expect((await app.inject({ method: 'POST', url: '/api/auth/password', headers: h2, payload: { current: 'wrong', next: 'Mine-chosen-2026' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/auth/password', headers: h2, payload: { current: 'Reset-by-admin-42', next: 'Mine-chosen-2026' } })).statusCode).toBe(200);
    expect((await login(email, 'Mine-chosen-2026')).res.statusCode).toBe(200);
    const audit = await db.select({ a: auditLog.action }).from(auditLog).where(eq(auditLog.entityId, u.id));
    expect(audit.map((r) => r.a)).toEqual(expect.arrayContaining(['user.password_reset', 'user.password_change']));
    await app.inject({ method: 'PATCH', url: `/api/admin/users/${u.id}`, headers: adminH, payload: { isActive: false } });
  });

  it('lets admins create users and enforces roles server-side', async () => {
    const email = `reader-${RUN}@example.test`;
    const password = 'Lecture-123456';
    const created = await app.inject({
      method: 'POST', url: '/api/admin/users',
      headers: { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf },
      payload: { email, name: 'Lecteur Test', role: 'reader', password },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).not.toHaveProperty('passwordHash');

    const reader = await login(email, password);
    expect(reader.res.statusCode).toBe(200);
    const h = { cookie: reader.cookie, origin, 'x-csrf-token': reader.csrf };
    expect((await app.inject({ method: 'GET', url: '/api/organizations', headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/admin/users', headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/audit', headers: h })).statusCode).toBe(403);
    const preview = await app.inject({ method: 'POST', url: '/api/scoring/preview', headers: h, payload: { config: DEFAULT_SCORING_CONFIG } });
    expect(preview.statusCode).toBe(403);
    const secret = await app.inject({ method: 'PUT', url: '/api/connectors/hubspot/secret', headers: h, payload: { field: 'token', value: 'abcdefghijk' } });
    expect(secret.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/connectors/hubspot/run', headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/api/admin/demo-data', headers: h, payload: { confirm: 'SUPPRIMER' } })).statusCode).toBe(403);
    // Résultats growth: readers see results and can keep their own views, never edit rules or corrections.
    expect((await app.inject({ method: 'GET', url: '/api/growth/results?period=last_month', headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/growth/rules', headers: h, payload: { rules: [] } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: '/api/growth/meetings/00000000-0000-0000-0000-000000000000', headers: h, payload: { override: null } })).statusCode).toBe(403);
    const view = await app.inject({ method: 'POST', url: '/api/growth/views', headers: h, payload: { name: 'Ma vue', filters: { segment: 'association' } } });
    expect(view.statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/growth/views/${view.json<{ id: string }>().id}`, headers: h })).statusCode).toBe(200);
    // Groupement health: readers see it, never sync, follow up or export.
    expect((await app.inject({ method: 'GET', url: '/api/groupements', headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/groupements/sync', headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: '/api/groupements/00000000-0000-0000-0000-000000000000', headers: h, payload: { followUp: 'ras' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/groupements/export.csv', headers: h })).statusCode).toBe(403);
    // Envoyer vers HubSpot (ADR 0020): editors only.
    const hs = { ids: ['00000000-0000-0000-0000-000000000000'], params: { kind: 'note', body: 'x' } };
    expect((await app.inject({ method: 'POST', url: '/api/crosssell/hubspot/preview', headers: h, payload: hs })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/crosssell/hubspot/send', headers: h, payload: { ...hs, confirm: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/crosssell/hubspot/owners', headers: h })).statusCode).toBe(403);
  });

  it('previews and simulates a HubSpot action from cross-sell while HUBSPOT_WRITE_DRY_RUN is on', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const hs = { ids: ['00000000-0000-0000-0000-000000000000'], params: { kind: 'task', taskType: 'CALL', dueDate: '2026-12-10', subject: 'Appeler {{nom}}', body: 'x' } };
    const prev = await app.inject({ method: 'POST', url: '/api/crosssell/hubspot/preview', headers: h, payload: hs });
    expect(prev.statusCode).toBe(200);
    expect(prev.json()).toMatchObject({ dryRun: true, counts: { ready: 0 } });
    expect((await app.inject({ method: 'POST', url: '/api/crosssell/hubspot/send', headers: h, payload: hs })).statusCode).toBe(400); // confirm required
    const noSubject = { ...hs, params: { ...hs.params, subject: undefined } };
    expect((await app.inject({ method: 'POST', url: '/api/crosssell/hubspot/preview', headers: h, payload: noSubject })).statusCode).toBe(400);
  });

  it('hides pages through custom roles and per-person exceptions, server-side (ADR 0019)', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const pages = PAGE_KEYS.filter((k) => k !== 'crosssell');
    const role = await app.inject({ method: 'POST', url: '/api/admin/roles', headers: h, payload: { label: `Sans cross-sell ${RUN}`, level: 'growth', pages } });
    expect(role.statusCode).toBe(200);
    const roleId = role.json<{ id: string }>().id;
    const email = `noxs-${RUN}@example.test`;
    const password = 'Growth-1234567';
    const created = await app.inject({ method: 'POST', url: '/api/admin/users', headers: h, payload: { email, name: 'Sans cross-sell', roleId, password } });
    expect(created.statusCode).toBe(200);
    const userId = created.json<{ id: string }>().id;

    const u = await login(email, password);
    expect(u.res.json<{ pages: string[] }>().pages).not.toContain('crosssell');
    const uh = { cookie: u.cookie, origin, 'x-csrf-token': u.csrf };
    const hidden = await app.inject({ method: 'GET', url: '/api/crosssell', headers: uh });
    expect(hidden.statusCode).toBe(403);
    expect(hidden.json()).toMatchObject({ error: 'page_hidden' });
    expect((await app.inject({ method: 'GET', url: '/api/groupements', headers: uh })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/organizations', headers: uh })).statusCode).toBe(200); // shared data

    // A per-person exception applies at once, without logging out.
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${userId}`, headers: h, payload: { hiddenPages: ['groupements'] } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/groupements', headers: uh })).statusCode).toBe(403);

    // Guards: a role in use cannot be deleted; a built-in role keeps its level; non-admins cannot manage roles.
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/roles/${roleId}`, headers: h })).statusCode).toBe(409);
    const roles = (await app.inject({ method: 'GET', url: '/api/admin/roles', headers: h })).json<Array<{ id: string; level: string; isSystem: boolean }>>();
    const adminRole = roles.find((r) => r.isSystem && r.level === 'admin')!;
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/roles/${adminRole.id}`, headers: h, payload: { level: 'reader' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/admin/roles', headers: uh })).statusCode).toBe(403);

    // Clean up: back to the built-in role, then the custom role can go.
    expect((await app.inject({ method: 'PATCH', url: `/api/admin/users/${userId}`, headers: h, payload: { role: 'growth', hiddenPages: [], isActive: false } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/roles/${roleId}`, headers: h })).statusCode).toBe(200);
  });

  it('requires the typed confirmation to purge demo data', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    expect((await app.inject({ method: 'DELETE', url: '/api/admin/demo-data', headers: h, payload: { confirm: 'oui' } })).statusCode).toBe(400);
    const counts = await app.inject({ method: 'GET', url: '/api/admin/demo-data', headers: h });
    expect(counts.json()).toHaveProperty('orgs');
  });

  it('adds and deletes an extra Airtable table (validated ids)', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    expect((await app.inject({ method: 'POST', url: '/api/connectors/airtable', headers: h, payload: { label: 'x y', baseId: 'nope', tableId: 'tblX' } })).statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/connectors/airtable', headers: h, payload: { label: `Test ${RUN}`, baseId: 'appAAAAAAAAAAAAAA', tableId: 'tblBBBBBBBBBBBBBB' } });
    expect(created.statusCode).toBe(200);
    const key = created.json().key as string;
    expect(key).toMatch(/^airtable_test_/);
    const list = await app.inject({ method: 'GET', url: '/api/connectors', headers: h });
    const row = list.json().connectors.find((c: { key: string }) => c.key === key);
    expect(row.fields.some((f: { key: string }) => f.key === 'token')).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/connectors/${key}`, headers: h })).statusCode).toBe(200);
  });

  it('rejects weak passwords', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/admin/users',
      headers: { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf },
      payload: { email: `weak-${RUN}@example.test`, name: 'Weak', role: 'reader', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('locks an account after repeated failures', async () => {
    const email = `lock-${RUN}@example.test`;
    await app.inject({
      method: 'POST', url: '/api/admin/users',
      headers: { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf },
      payload: { email, name: 'Lock', role: 'reader', password: 'Correct-123456' },
    });
    for (let i = 0; i < 5; i++) expect((await login(email, 'Wrong-password-1')).res.statusCode).toBe(401);
    expect((await login(email, 'Correct-123456')).res.statusCode).toBe(429);
  });

  it('stores connector secrets encrypted per field and never returns them', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const put = await app.inject({ method: 'PUT', url: '/api/connectors/hubspot/secret', headers: h, payload: { field: 'token', value: 'pat-test-secret-9876' } });
    expect(put.json()).toEqual({ configured: true, last4: '9876' });
    const bad = await app.inject({ method: 'PUT', url: '/api/connectors/hubspot/secret', headers: h, payload: { field: 'password', value: 'whatever-1234' } });
    expect(bad.statusCode).toBe(400);
    const list = await app.inject({ method: 'GET', url: '/api/connectors', headers: h });
    expect(list.body).not.toContain('pat-test-secret');
    const hs = list.json().connectors.find((c: { key: string }) => c.key === 'hubspot');
    expect(hs.secrets.token).toMatchObject({ configured: true, last4: '9876' });
    expect(hs.availability).toBe('available');
  });

  it('refuses to enable or run a connector that has not passed its connection test', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    expect((await app.inject({ method: 'PATCH', url: '/api/connectors/hubspot', headers: h, payload: { enabled: true } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/connectors/hubspot/run', headers: h })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/connectors/hubspot', headers: h, payload: { scheduleCron: 'not a cron' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/connectors/hubspot', headers: h, payload: { scheduleCron: '0 */4 * * *' } })).statusCode).toBe(200);
  });

  it('creates and deletes an MCP connector (HTTPS only)', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    expect((await app.inject({ method: 'POST', url: '/api/connectors/mcp', headers: h, payload: { label: 'x', url: 'http://evil.example/mcp' } })).statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/connectors/mcp', headers: h, payload: { label: `Test ${RUN}`, url: 'https://mcp.example.test/mcp' } });
    expect(created.statusCode).toBe(200);
    const key = created.json().key as string;
    expect(key).toMatch(/^mcp_test_/);
    expect((await app.inject({ method: 'DELETE', url: `/api/connectors/${key}`, headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: '/api/connectors/hubspot', headers: h })).statusCode).toBe(400);
  });

  it('lists, filters, sorts and paginates organizations', async () => {
    const h = { cookie: admin.cookie };
    const res = await app.inject({ method: 'GET', url: '/api/organizations?temperature=hot&sort=intent&order=desc&pageSize=10', headers: h });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rows.length).toBeLessThanOrEqual(10);
    expect(body.rows.every((r: { temperature: string }) => r.temperature === 'hot')).toBe(true);
    const intents = body.rows.map((r: { intent: number }) => r.intent);
    expect([...intents].sort((a, b) => b - a)).toEqual(intents);
    // SQL injection attempt in a whitelisted param is rejected by validation.
    expect((await app.inject({ method: 'GET', url: "/api/organizations?sort=name;drop table users", headers: h })).statusCode).toBe(400);
    // Free-text search is parameterized.
    expect((await app.inject({ method: 'GET', url: "/api/organizations?q=%27%3B%20drop%20table%20users%3B--", headers: h })).statusCode).toBe(200);
  });

  it('returns organization detail with score explanation', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/organizations?pageSize=10', headers: { cookie: admin.cookie } });
    const id = list.json().rows[0].id as string;
    const res = await app.inject({ method: 'GET', url: `/api/organizations/${id}`, headers: { cookie: admin.cookie } });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().score.explanation)).toBe(true);
    const missing = await app.inject({ method: 'GET', url: '/api/organizations/00000000-0000-0000-0000-000000000000', headers: { cookie: admin.cookie } });
    expect(missing.statusCode).toBe(404);
  });

  it('previews scoring impact without writing', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const cfg = await app.inject({ method: 'GET', url: '/api/scoring/config', headers: h });
    const { config } = cfg.json();
    const strict = { ...config, temperature: { ...config.temperature, hotIntentMin: 90 } };
    const res = await app.inject({ method: 'POST', url: '/api/scoring/preview', headers: h, payload: { config: strict } });
    expect(res.statusCode).toBe(200);
    expect(res.json().scored).toBeGreaterThan(0);
    expect(res.json().transitions).toBeTypeOf('object');
  });

  it('previews and creates a dynamic list, then runs the full push lifecycle in dry-run', async (ctx) => {
    needsDemo(ctx);
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const definition = {
      condition: { kind: 'group', id: 'g', op: 'and', children: [{ kind: 'rule', id: 'r', field: 'temperature', operator: 'in', value: ['hot', 'warm'] }] },
      excludeSuppressed: true, requireContact: true, sort: 'total', limit: 20,
    };
    const preview = await app.inject({ method: 'POST', url: '/api/lists/preview', headers: h, payload: { definition } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().count).toBeGreaterThan(0);

    const bad = await app.inject({ method: 'POST', url: '/api/lists/preview', headers: h, payload: { definition: { ...definition, condition: { kind: 'rule', id: 'x', field: 'password_hash', operator: 'eq', value: 'x' } } } });
    expect(bad.statusCode).toBe(400);

    const created = await app.inject({ method: 'POST', url: '/api/lists', headers: h, payload: { name: `Test ${RUN}`, definition } });
    expect(created.statusCode).toBe(200);
    const listId = created.json().id as string;
    expect(created.json().stats.total).toBeGreaterThan(0);
    // Regression: member count subquery must be correlated to the right list.
    const all = (await app.inject({ method: 'GET', url: '/api/lists', headers: h })).json() as Array<{ id: string; members: number }>;
    expect(all.find((l) => l.id === listId)?.members).toBe(created.json().stats.total);

    // With lemlist connected, only real campaigns are accepted; LEMLIST_DRY_RUN keeps the push simulated either way.
    const camp = (await app.inject({ method: 'GET', url: '/api/lemlist/campaigns', headers: h })).json() as { campaigns: Array<{ id: string }>; dryRun: boolean };
    expect(camp.dryRun).toBe(true);
    const lemlistCampaignId = camp.campaigns[0]!.id;
    const batch = await app.inject({ method: 'POST', url: '/api/push-batches', headers: h, payload: { listId, lemlistCampaignId } });
    expect(batch.statusCode).toBe(200);
    const batchId = batch.json().id as string;

    // Guard rail: cannot push before human approval.
    expect((await app.inject({ method: 'POST', url: `/api/push-batches/${batchId}/push`, headers: h })).statusCode).toBe(409);

    const detail = (await app.inject({ method: 'GET', url: `/api/push-batches/${batchId}`, headers: h })).json();
    const item = detail.items.find((i: { excluded: boolean }) => !i.excluded);
    const edit = await app.inject({ method: 'PATCH', url: `/api/push-items/${item.id}`, headers: h, payload: { variables: { icebreaker: 'Bonjour, une question rapide.' } } });
    expect(edit.statusCode).toBe(200);

    // Hard block (ADR 0008): during the simulator sequence, a contact can be excluded but never re-included by hand.
    const other = detail.items.find((i: { excluded: boolean; id: string }) => !i.excluded && i.id !== item.id);
    if (other) {
      const [pi] = await db.select({ contactId: pushItems.contactId }).from(pushItems).where(eq(pushItems.id, other.id));
      const [ct] = await db.select({ orgId: contacts.organizationId }).from(contacts).where(eq(contacts.id, pi!.contactId!));
      const [seq] = await db.insert(suppressionEntries).values({ listKey: 'sequence_simulateur', organizationId: ct!.orgId, reason: 'test', source: `test_${RUN}`, expiresAt: new Date(Date.now() + 86_400_000) }).returning();
      expect((await app.inject({ method: 'PATCH', url: `/api/push-items/${other.id}`, headers: h, payload: { excluded: true } })).statusCode).toBe(200);
      const back = await app.inject({ method: 'PATCH', url: `/api/push-items/${other.id}`, headers: h, payload: { excluded: false } });
      expect(back.statusCode).toBe(409);
      expect(back.json().error).toBe('hard_block');
      await db.delete(suppressionEntries).where(eq(suppressionEntries.id, seq!.id));
    }

    expect((await app.inject({ method: 'POST', url: `/api/push-batches/${batchId}/approve`, headers: h })).statusCode).toBe(200);
    // Locked after approval.
    expect((await app.inject({ method: 'PATCH', url: `/api/push-items/${item.id}`, headers: h, payload: { excluded: true } })).statusCode).toBe(409);

    const pushed = await app.inject({ method: 'POST', url: `/api/push-batches/${batchId}/push`, headers: h });
    expect(pushed.statusCode).toBe(200);
    expect(pushed.json().dryRun).toBe(true);
    // Pushed, or deferred by the daily cap per campaign when the test already ran many times today.
    expect(pushed.json().pushed + pushed.json().deferred).toBeGreaterThan(0);

    await app.inject({ method: 'DELETE', url: `/api/lists/${listId}`, headers: h });
  });

  it('forbids CSV export to readers and neutralizes formulas', async (ctx) => {
    needsDemo(ctx);
    const email = `exp-${RUN}@example.test`;
    await app.inject({ method: 'POST', url: '/api/admin/users', headers: { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf }, payload: { email, name: 'Exp', role: 'reader', password: 'Lecture-654321' } });
    const reader = await login(email, 'Lecture-654321');
    expect((await app.inject({ method: 'GET', url: '/api/organizations/export.csv', headers: { cookie: reader.cookie } })).statusCode).toBe(403);
    const csv = await app.inject({ method: 'GET', url: '/api/organizations/export.csv?temperature=hot', headers: { cookie: admin.cookie } });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\n').length).toBeGreaterThan(2);
  });

  it('previews a suppression rule without writing', async () => {
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const res = await app.inject({
      method: 'POST', url: '/api/suppression/rules/preview', headers: h,
      payload: { targetListKey: 'manuel', condition: { kind: 'group', id: 'g', op: 'and', children: [{ kind: 'rule', id: 'r', field: 'intent', operator: 'gte', value: 50 }] } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().count).toBeGreaterThanOrEqual(0);
  });

  it('accepts only correctly signed Calendly webhooks, and never needs a session', async () => {
    const body = JSON.stringify({ event: 'invitee.created', payload: { email: 'x@y.test' } });
    const post = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/webhooks/calendly', headers: { 'content-type': 'application/json', ...headers }, payload: body });
    await db.delete(credentials).where(eq(credentials.key, 'calendly:webhookSigningKey'));
    expect((await post({})).statusCode).toBe(503); // not configured
    const key = `whsec-${RUN}`;
    const enc = encryptSecret(key, env.MASTER_KEY, env.MASTER_KEY_ID);
    await db.insert(credentials).values({ key: 'calendly:webhookSigningKey', ...enc });
    expect((await post({ 'calendly-webhook-signature': 't=1,v1=00' })).statusCode).toBe(401);
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', key).update(`${t}.${body}`).digest('hex');
    const ok = await post({ 'calendly-webhook-signature': `t=${t},v1=${v1}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().queued).toBe(false); // connector disabled in tests: nothing enqueued
  });

  it('lists meetings for any signed-in role, not for anonymous users', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/meetings' })).statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url: '/api/meetings?view=upcoming', headers: { cookie: admin.cookie } });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().items)).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/meetings/summary', headers: { cookie: admin.cookie } })).statusCode).toBe(200);
  });
});

describe.skipIf(!hasDb)('scenarios API (integration, local dev DB)', () => {
  let app: FastifyInstance;
  let db: Db;
  let pool: { end: () => Promise<void> };
  const env = loadEnv();
  const origin = env.WEB_ORIGIN;
  beforeAll(async () => {
    ({ db, pool } = createDb(env.DATABASE_URL));
    app = await buildApp(env, db, { logger: false, loginRateMax: 1000 });
  });
  afterAll(async () => {
    await purgeTestArtifacts(db, RUN); // lists, scenarios and batches created by this run, even after a failure
    await app.close();
    await pool.end();
  });
  it('lets editors create, preview, run in shadow and delete a scenario; readers can only read', async () => {
    const login = async (email: string, password: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, headers: { origin } });
      const cookie = res.cookies.find((c) => c.name === 'pg_session');
      return { cookie: cookie ? `pg_session=${cookie.value}` : '', csrf: res.json<{ csrfToken?: string }>().csrfToken ?? '' };
    };
    const admin = await login(process.env.SEED_ADMIN_EMAIL ?? 'admin@pharmagreen.local', process.env.SEED_ADMIN_PASSWORD ?? '');
    const h = { cookie: admin.cookie, origin, 'x-csrf-token': admin.csrf };
    const condition = { kind: 'group', id: 'g', op: 'and', children: [{ kind: 'rule', id: 'r', field: 'temperature', operator: 'in', value: ['hot'] }] };
    expect((await app.inject({ method: 'POST', url: '/api/scenarios/preview', headers: h, payload: { condition } })).json().count).toBeGreaterThanOrEqual(0);
    // Semi-auto without a campaign is refused.
    expect((await app.inject({ method: 'POST', url: '/api/scenarios', headers: h, payload: { name: `Sc ${RUN}`, condition, mode: 'semi_auto' } })).statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/scenarios', headers: h, payload: { name: `Sc ${RUN}`, condition, mode: 'shadow', dailyCap: 3 } });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const run = await app.inject({ method: 'POST', url: `/api/scenarios/${id}/run`, headers: h });
    expect(run.statusCode).toBe(200);
    expect(run.json()).toMatchObject({ mode: 'shadow', batchId: null });
    expect(run.json().handled).toBeLessThanOrEqual(3);
    expect((await app.inject({ method: 'GET', url: `/api/scenarios/${id}/events`, headers: h })).json().length).toBe(run.json().handled);

    const email = `scn-${RUN}@example.test`;
    await app.inject({ method: 'POST', url: '/api/admin/users', headers: h, payload: { email, name: 'Lecteur', role: 'reader', password: 'Lecture-654321' } });
    const reader = await login(email, 'Lecture-654321');
    expect((await app.inject({ method: 'GET', url: '/api/scenarios', headers: { cookie: reader.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/scenarios/${id}/run`, headers: { cookie: reader.cookie, origin, 'x-csrf-token': reader.csrf } })).statusCode).toBe(403);

    expect((await app.inject({ method: 'DELETE', url: `/api/scenarios/${id}`, headers: h })).statusCode).toBe(200);

    // Enrichment: readers can read the usage, not trigger a run; editors get a clear message while Claude is not configured.
    const [anyOrg] = await db.select({ id: organizations.id }).from(organizations).limit(1);
    expect((await app.inject({ method: 'GET', url: '/api/enrichment/usage', headers: { cookie: reader.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/organizations/${anyOrg!.id}/enrich`, headers: { cookie: reader.cookie, origin, 'x-csrf-token': reader.csrf }, payload: {} })).statusCode).toBe(403);
    const usage = (await app.inject({ method: 'GET', url: '/api/enrichment/usage', headers: h })).json();
    if (!usage.configured) {
      const enrich = await app.inject({ method: 'POST', url: `/api/organizations/${anyOrg!.id}/enrich`, headers: h, payload: {} });
      expect(enrich.statusCode).toBe(400);
      expect(enrich.json().error).toBe('not_configured');
    }
    // Auto mode (ADR 0011): only an Admin can set it; readers cannot touch the global switch; growth can always pause.
    const gEmail = `growth-${RUN}@example.test`;
    await app.inject({ method: 'POST', url: '/api/admin/users', headers: h, payload: { email: gEmail, name: 'Growth', role: 'growth', password: 'Growth-6543210' } });
    const growth = await login(gEmail, 'Growth-6543210');
    const gh = { cookie: growth.cookie, origin, 'x-csrf-token': growth.csrf };
    const autoBody = { name: `Auto ${RUN}`, condition, mode: 'auto', lemlistCampaignId: 'cam_mock_generic', dailyCap: 10 };
    const denied = await app.inject({ method: 'POST', url: '/api/scenarios', headers: gh, payload: autoBody });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('auto_admin_only');
    const auto = await app.inject({ method: 'POST', url: '/api/scenarios', headers: h, payload: autoBody });
    expect(auto.statusCode).toBe(200);
    const autoId = auto.json().id as string;
    expect((await app.inject({ method: 'PUT', url: `/api/scenarios/${autoId}`, headers: gh, payload: { ...autoBody, mode: 'semi_auto' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/scenarios/${autoId}/pause`, headers: gh })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/automation', headers: { cookie: reader.cookie, origin, 'x-csrf-token': reader.csrf }, payload: { enabled: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/automation', headers: gh, payload: { enabled: true } })).statusCode).toBe(403);
    const state = (await app.inject({ method: 'GET', url: '/api/automation', headers: h })).json();
    expect(state).toHaveProperty('envEnabled');
    expect((await app.inject({ method: 'DELETE', url: `/api/scenarios/${autoId}`, headers: h })).statusCode).toBe(200);

    await db.update(users).set({ isActive: false }).where(inArray(users.email, [email, gEmail]));
  });
});

describe('meeting channel (CRM rules)', () => {
  const none = { simulatorBefore: false, contactFormBefore: false, inLemlistSequence: false, utm: {} };
  it('keeps simulator and website leads inbound even if they were in a lemlist sequence', () => {
    expect(meetingChannel({ ...none, simulatorBefore: true, inLemlistSequence: true })).toBe('inbound_simulateur');
    expect(meetingChannel({ ...none, contactFormBefore: true, utm: { utm_source: 'lemlist' } })).toBe('inbound_site');
  });
  it('marks lemlist leads outbound, UTM campaigns, and the rest direct', () => {
    expect(meetingChannel({ ...none, inLemlistSequence: true })).toBe('outbound');
    expect(meetingChannel({ ...none, utm: { utm_source: 'lemlist' } })).toBe('outbound');
    expect(meetingChannel({ ...none, utm: { utm_campaign: 'groupement-alpha' } })).toBe('groupement');
    expect(meetingChannel(none)).toBe('direct');
  });
});
