import cronParser from 'cron-parser';
import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { adapterFor, AIRTABLE_OAUTH, finishMcpOAuth, finishOAuth2, startMcpOAuth, startOAuth2, withDefaultMappings } from '@pg/connectors';
import { auditLog, connectorContext, connectors, credentials, oauthRedirectUrl, oauthStore, suppressionEntries, syncRuns, systemState } from '@pg/db';
import { airtableConfigSchema, anthropicConfigSchema, brevoConfigSchema, calendlyConfigSchema, CATALOG_BY_KEY, catalogKeyFor, hubspotConfigSchema, lemlistConfigSchema, mcpConfigSchema, webflowConfigSchema, type ConnectorCatalogEntry } from '@pg/shared';
import { encryptSecret } from '../crypto.js';
import type { Env } from '../env.js';
import { enqueueSync } from '../queue.js';
import { ADMINS, ALL } from './roles.js';

const keyParam = z.object({ key: z.string().regex(/^[a-z0-9_]+$/).max(60) });

const MCP_CATALOG = (label: string): ConnectorCatalogEntry => ({
  key: 'mcp',
  label,
  category: 'mcp',
  availability: 'available',
  description: 'Serveur MCP (outil interne). Seuls les outils de lecture que vous autorisez sont appelés.',
  feeds: ['Blacklists (selon les outils configurés)'],
  scopes: ['Jeton du serveur MCP (lecture seule recommandée)'],
  docsUrl: 'https://modelcontextprotocol.io/',
  fields: [{ key: 'token', label: 'Jeton d’accès (Bearer)', type: 'secret', required: false, help: 'Laissez vide si le serveur ne demande pas d’authentification.' }],
  defaultCron: '0 */4 * * *',
});

export function nextRun(cron: string | null, enabled: boolean): string | null {
  if (!cron || !enabled) return null;
  try {
    return cronParser.parseExpression(cron, { tz: 'Europe/Paris' }).next().toDate().toISOString();
  } catch {
    return null;
  }
}

function configSchemaFor(key: string) {
  if (key === 'hubspot') return hubspotConfigSchema;
  if (key === 'airtable' || key.startsWith('airtable_')) return airtableConfigSchema;
  if (key === 'webflow') return webflowConfigSchema;
  if (key === 'brevo') return brevoConfigSchema;
  if (key === 'lemlist') return lemlistConfigSchema;
  if (key.startsWith('calendly')) return calendlyConfigSchema;
  if (key === 'anthropic') return anthropicConfigSchema;
  if (key.startsWith('mcp_')) return mcpConfigSchema;
  return z.object({}).passthrough();
}

export const connectorRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const catalogFor = (row: { key: string; label: string; kind: string }) => (row.kind === 'mcp' ? MCP_CATALOG(row.label) : CATALOG_BY_KEY.get(catalogKeyFor(row.key)));

  app.get('/api/connectors', { config: { auth: ALL } }, async (req) => {
    const isAdmin = req.user!.role === 'admin';
    const [rows, creds, lastRuns, worker] = await Promise.all([
      app.db.select().from(connectors).orderBy(connectors.label),
      app.db.select({ key: credentials.key, last4: credentials.last4, updatedAt: credentials.updatedAt }).from(credentials),
      app.db
        .selectDistinctOn([syncRuns.connectorKey], { key: syncRuns.connectorKey, status: syncRuns.status, startedAt: syncRuns.startedAt, finishedAt: syncRuns.finishedAt, readCount: syncRuns.readCount, error: syncRuns.error })
        .from(syncRuns)
        .orderBy(syncRuns.connectorKey, desc(syncRuns.startedAt)),
      app.db.select().from(systemState).where(inArray(systemState.key, ['worker', 'runner'])),
    ]);
    const runByKey = new Map(lastRuns.map((r) => [r.key, r]));
    const w = worker.find((x) => x.key === 'worker');
    // Scheduled one-shot runs (GitHub Actions, ADR 0021): last run and the connectors that failed in it.
    const r = worker.find((x) => x.key === 'runner');
    const rv = (r?.value ?? {}) as { failed?: string[] };
    return {
      worker: { alive: !!w && Date.now() - w.updatedAt.getTime() < 150_000, lastSeen: w?.updatedAt ?? null },
      runner: r ? { lastRunAt: r.updatedAt, failed: rv.failed ?? [], recent: Date.now() - r.updatedAt.getTime() < 26 * 3_600_000 } : null,
      connectors: rows.map((c) => {
        const cat = catalogFor(c);
        const secrets = Object.fromEntries(
          (cat?.fields ?? []).filter((f) => f.type === 'secret').map((f) => {
            const cr = creds.find((x) => x.key === `${c.key}:${f.key}`);
            return [f.key, cr ? { configured: true, last4: isAdmin ? cr.last4 : undefined, updatedAt: cr.updatedAt } : { configured: false }];
          }),
        );
        return {
          key: c.key,
          label: c.label,
          kind: c.kind,
          category: cat?.category ?? 'mcp',
          availability: cat?.availability ?? 'planned',
          description: cat?.description ?? '',
          feeds: cat?.feeds ?? [],
          scopes: cat?.scopes ?? [],
          docsUrl: cat?.docsUrl ?? null,
          fields: cat?.fields ?? [],
          enabled: c.enabled,
          scheduleCron: c.scheduleCron,
          nextRunAt: nextRun(c.scheduleCron, c.enabled),
          config: c.config,
          discovered: isAdmin ? c.discovered : null,
          lastTestAt: c.lastTestAt,
          lastTestOk: c.lastTestOk,
          lastTestMessage: c.lastTestMessage,
          lastSuccessAt: c.lastSuccessAt,
          lastError: c.lastError,
          secrets,
          oauth: c.kind === 'mcp' || c.key === 'airtable' ? { connected: creds.some((x) => x.key === `${c.key}:oauth_tokens`), redirectUrl: oauthRedirectUrl() } : null,
          lastRun: runByKey.get(c.key) ?? null,
        };
      }),
    };
  });

  app.get('/api/connectors/:key/runs', { config: { auth: ALL }, schema: { params: keyParam } }, async (req) =>
    app.db.select().from(syncRuns).where(eq(syncRuns.connectorKey, req.params.key)).orderBy(desc(syncRuns.startedAt)).limit(30),
  );

  const loadRow = async (key: string) => (await app.db.select().from(connectors).where(eq(connectors.key, key)))[0];

  app.put(
    '/api/connectors/:key/secret',
    { config: { auth: ADMINS }, schema: { params: keyParam, body: z.object({ field: z.string().regex(/^[a-zA-Z]+$/).max(40).default('token'), value: z.string().min(4).max(4000) }) } },
    async (req, reply) => {
      const row = await loadRow(req.params.key);
      if (!row) return reply.code(404).send({ error: 'not_found', message: 'Connecteur inconnu.' });
      const field = catalogFor(row)?.fields.find((f) => f.key === req.body.field && f.type === 'secret');
      if (!field) return reply.code(400).send({ error: 'field', message: 'Champ secret inconnu pour ce connecteur.' });
      // Airtable personal access tokens start with « pat ». Anything else is usually an OAuth client id or secret pasted
      // in the wrong field — refusing it avoids a broken token silently overriding a working OAuth connection.
      if ((row.key === 'airtable' || row.key.startsWith('airtable_')) && field.key === 'token' && !req.body.value.trim().startsWith('pat'))
        return reply.code(400).send({ error: 'not_pat', message: 'Ce n’est pas un Personal Access Token Airtable (il commence par « pat »). Pour l’OAuth : Client ID dans son champ, secret dans « Client secret ».' });
      const enc = encryptSecret(req.body.value.trim(), env.MASTER_KEY, env.MASTER_KEY_ID);
      const credKey = `${row.key}:${field.key}`;
      await app.db
        .insert(credentials)
        .values({ key: credKey, ...enc, updatedBy: req.user!.id })
        .onConflictDoUpdate({ target: credentials.key, set: { ...enc, updatedBy: req.user!.id, updatedAt: new Date() } });
      // A new secret invalidates the previous connection test.
      await app.db.update(connectors).set({ lastTestOk: null, lastTestMessage: 'Secret modifié : relancez le test.' }).where(eq(connectors.key, row.key));
      await app.audit(req, 'secret.set', 'credential', credKey, null, { last4: enc.last4 });
      return { configured: true, last4: enc.last4 };
    },
  );

  app.delete(
    '/api/connectors/:key/secret/:field',
    { config: { auth: ADMINS }, schema: { params: keyParam.extend({ field: z.string().regex(/^[a-zA-Z]+$/) }) } },
    async (req) => {
      await app.db.delete(credentials).where(eq(credentials.key, `${req.params.key}:${req.params.field}`));
      await app.db.update(connectors).set({ enabled: false, lastTestOk: null }).where(eq(connectors.key, req.params.key));
      await app.audit(req, 'secret.delete', 'credential', `${req.params.key}:${req.params.field}`);
      return { ok: true };
    },
  );

  app.post('/api/connectors/:key/test', { config: { auth: ADMINS }, schema: { params: keyParam } }, async (req, reply) => {
    const row = await loadRow(req.params.key);
    const adapter = adapterFor(req.params.key);
    if (!row || !adapter) return reply.code(400).send({ error: 'unavailable', message: 'Ce connecteur n’est pas encore disponible.' });
    const ctx = await connectorContext(app.db, row.key, env.MASTER_KEY);
    let result;
    try {
      result = await adapter.health(ctx);
    } catch (e) {
      result = { ok: false, message: (e as Error).message };
    }
    let config = row.config;
    if (result.ok && row.key === 'hubspot' && result.discovered) {
      config = withDefaultMappings(hubspotConfigSchema.parse(row.config ?? {}), result.discovered as never);
    }
    await app.db
      .update(connectors)
      .set({ lastTestAt: new Date(), lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 500), discovered: result.discovered ?? row.discovered, config, ...(result.ok ? {} : { enabled: false }) })
      .where(eq(connectors.key, row.key));
    await app.audit(req, 'connector.test', 'connector', row.key, null, { ok: result.ok });
    return { ok: result.ok, message: result.message, discovered: result.discovered ?? null, config };
  });

  // ─── OAuth for MCP servers (the person authorizes with their own account; no token is pasted) ─────────────────
  const OAUTH_STATE_TTL_MS = 15 * 60_000;
  const runTest = async (key: string) => {
    const adapter = adapterFor(key);
    if (!adapter) return { ok: false, message: 'Connecteur indisponible.' };
    let result;
    try {
      result = await adapter.health(await connectorContext(app.db, key, env.MASTER_KEY));
    } catch (e) {
      result = { ok: false, message: (e as Error).message };
    }
    await app.db.update(connectors).set({ lastTestAt: new Date(), lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 500), ...(result.discovered ? { discovered: result.discovered } : {}) }).where(eq(connectors.key, key));
    return result;
  };

  app.post('/api/connectors/:key/oauth/start', { config: { auth: ADMINS }, schema: { params: keyParam } }, async (req, reply) => {
    const row = await loadRow(req.params.key);
    // Airtable: OAuth 2.0 + PKCE with the integration the customer registered (client id in the config).
    if (row?.key === 'airtable') {
      const clientId = airtableConfigSchema.parse(row.config ?? {}).oauthClientId;
      if (!clientId) return reply.code(400).send({ error: 'client_id', message: 'Renseignez d’abord le Client ID de votre intégration OAuth Airtable.' });
      const ctx = await connectorContext(app.db, row.key, env.MASTER_KEY);
      const state = randomBytes(24).toString('base64url');
      await app.db.insert(systemState).values({ key: `oauth_state:${state}`, value: { connector: row.key, by: req.user!.id, at: Date.now(), kind: 'oauth2' } });
      const authorizeUrl = await startOAuth2(AIRTABLE_OAUTH, { clientId, clientSecret: ctx.secrets.oauthClientSecret ?? null, redirectUrl: oauthRedirectUrl() }, oauthStore(app.db, row.key, env.MASTER_KEY), state);
      await app.audit(req, 'connector.oauth_start', 'connector', row.key, null, { provider: 'airtable', scopes: AIRTABLE_OAUTH.scopes });
      return { authorizeUrl };
    }
    if (!row || row.kind !== 'mcp') return reply.code(400).send({ error: 'not_oauth', message: 'Ce connecteur ne se connecte pas par OAuth.' });
    const url = mcpConfigSchema.parse(row.config ?? {}).url;
    const state = randomBytes(24).toString('base64url');
    await app.db.insert(systemState).values({ key: `oauth_state:${state}`, value: { connector: row.key, by: req.user!.id, at: Date.now() } });
    try {
      const r = await startMcpOAuth(url, oauthStore(app.db, row.key, env.MASTER_KEY), oauthRedirectUrl(), state);
      await app.audit(req, 'connector.oauth_start', 'connector', row.key, null, { url });
      if ('authorized' in r) {
        await app.db.delete(systemState).where(eq(systemState.key, `oauth_state:${state}`));
        const t = await runTest(row.key);
        return { authorized: true, ok: t.ok, message: t.message };
      }
      return { authorizeUrl: r.authorizeUrl };
    } catch (e) {
      await app.db.delete(systemState).where(eq(systemState.key, `oauth_state:${state}`));
      return reply.code(502).send({ error: 'oauth_discovery', message: `Le serveur n’accepte pas la connexion OAuth : ${(e as Error).message}` });
    }
  });

  // The authorization server sends the browser back here. Public route: the single-use `state` (15 min) is the proof.
  app.get(
    '/api/connectors/oauth/callback',
    {
      config: { auth: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { querystring: z.object({ code: z.string().max(4000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional(), error_description: z.string().max(500).optional() }) },
    },
    async (req, reply) => {
      const back = (params: Record<string, string>) => reply.redirect(`${env.WEB_ORIGIN}/connecteurs?${new URLSearchParams(params).toString()}`);
      const { code, state, error, error_description } = req.query;
      if (!state) return back({ oauth: 'error', message: 'Réponse OAuth incomplète.' });
      const [st] = await app.db.select().from(systemState).where(eq(systemState.key, `oauth_state:${state}`));
      await app.db.delete(systemState).where(eq(systemState.key, `oauth_state:${state}`));
      const v = st?.value as { connector?: string; by?: string; at?: number } | undefined;
      if (!v?.connector || !v.at || Date.now() - v.at > OAUTH_STATE_TTL_MS) return back({ oauth: 'error', message: 'Lien d’autorisation expiré : recommencez.' });
      if (error || !code) return back({ oauth: 'error', key: v.connector, message: error_description ?? error ?? 'Autorisation refusée.' });
      const row = await loadRow(v.connector);
      if (!row) return back({ oauth: 'error', message: 'Connecteur introuvable.' });
      try {
        if ((v as { kind?: string }).kind === 'oauth2') {
          const ctx = await connectorContext(app.db, row.key, env.MASTER_KEY);
          const clientId = airtableConfigSchema.parse(row.config ?? {}).oauthClientId ?? '';
          await finishOAuth2(AIRTABLE_OAUTH, { clientId, clientSecret: ctx.secrets.oauthClientSecret ?? null, redirectUrl: oauthRedirectUrl() }, oauthStore(app.db, row.key, env.MASTER_KEY), code);
        } else {
          await finishMcpOAuth(mcpConfigSchema.parse(row.config ?? {}).url, oauthStore(app.db, row.key, env.MASTER_KEY), oauthRedirectUrl(), code);
        }
      } catch (e) {
        return back({ oauth: 'error', key: row.key, message: (e as Error).message.slice(0, 200) });
      }
      const t = await runTest(row.key);
      await app.db.insert(auditLog).values({ actorId: v.by ?? null, action: 'connector.oauth_connected', entity: 'connector', entityId: row.key, before: null, after: { ok: t.ok } });
      return back({ oauth: t.ok ? 'ok' : 'error', key: row.key, message: t.message.slice(0, 200) });
    },
  );

  app.post('/api/connectors/:key/oauth/disconnect', { config: { auth: ADMINS }, schema: { params: keyParam } }, async (req, reply) => {
    const row = await loadRow(req.params.key);
    if (!row || (row.kind !== 'mcp' && row.key !== 'airtable')) return reply.code(400).send({ error: 'not_oauth', message: 'Ce connecteur ne se connecte pas par OAuth.' });
    await app.db.delete(credentials).where(like(credentials.key, `${row.key}:oauth_%`));
    await app.db.update(connectors).set({ enabled: false, lastTestOk: null, lastTestMessage: 'Déconnecté (OAuth révoqué dans l’outil).' }).where(eq(connectors.key, row.key));
    await app.audit(req, 'connector.oauth_disconnect', 'connector', row.key, null, null);
    return { ok: true };
  });

  app.patch(
    '/api/connectors/:key',
    {
      config: { auth: ADMINS },
      schema: {
        params: keyParam,
        body: z.object({
          enabled: z.boolean().optional(),
          scheduleCron: z.string().max(60).nullable().optional(),
          config: z.record(z.string(), z.unknown()).optional(),
          label: z.string().trim().min(2).max(60).optional(),
        }),
      },
    },
    async (req, reply) => {
      const row = await loadRow(req.params.key);
      if (!row) return reply.code(404).send({ error: 'not_found', message: 'Connecteur inconnu.' });
      const { enabled, scheduleCron, config, label } = req.body;
      if (scheduleCron) {
        try {
          cronParser.parseExpression(scheduleCron);
        } catch {
          return reply.code(400).send({ error: 'cron', message: 'Fréquence (cron) invalide.' });
        }
      }
      let parsedConfig: Record<string, unknown> | undefined;
      if (config) {
        const r = configSchemaFor(row.key).safeParse({ ...(row.config ?? {}), ...config });
        if (!r.success) return reply.code(400).send({ error: 'config', message: r.error.issues[0]?.message ?? 'Configuration invalide.' });
        parsedConfig = r.data as Record<string, unknown>;
      }
      if (enabled === true && !row.lastTestOk) {
        return reply.code(400).send({ error: 'untested', message: 'Testez la connexion avec succès avant d’activer la synchronisation.' });
      }
      const [after] = await app.db
        .update(connectors)
        .set({
          ...(enabled !== undefined ? { enabled } : {}),
          ...(scheduleCron !== undefined ? { scheduleCron } : {}),
          ...(parsedConfig ? { config: parsedConfig } : {}),
          ...(label && row.kind === 'mcp' ? { label } : {}),
        })
        .where(eq(connectors.key, row.key))
        .returning();
      await app.audit(req, 'connector.update', 'connector', row.key, { enabled: row.enabled, scheduleCron: row.scheduleCron, config: row.config }, { enabled: after?.enabled, scheduleCron: after?.scheduleCron, config: after?.config });
      return { ok: true };
    },
  );

  app.post('/api/connectors/:key/run', { config: { auth: ADMINS }, schema: { params: keyParam } }, async (req, reply) => {
    const row = await loadRow(req.params.key);
    if (!row || !adapterFor(row.key)) return reply.code(400).send({ error: 'unavailable', message: 'Connecteur indisponible.' });
    if (!row.lastTestOk) return reply.code(400).send({ error: 'untested', message: 'Testez la connexion avec succès avant de lancer une synchronisation.' });
    const jobId = await enqueueSync(env.DATABASE_URL, row.key);
    await app.audit(req, 'connector.run', 'connector', row.key, null, { jobId });
    return { queued: !!jobId, jobId, message: jobId ? 'Synchronisation mise en file : le worker la lance.' : 'Une synchronisation est déjà en attente pour ce connecteur.' };
  });

  app.post(
    '/api/connectors/mcp',
    { config: { auth: ADMINS }, schema: { body: z.object({ label: z.string().trim().min(2).max(60), url: mcpConfigSchema.shape.url }) } },
    async (req, reply) => {
      const slug = req.body.label.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'serveur';
      const key = `mcp_${slug}`;
      if (await loadRow(key)) return reply.code(409).send({ error: 'exists', message: 'Un MCP porte déjà ce nom.' });
      await app.db.insert(connectors).values({ key, label: req.body.label, kind: 'mcp', mode: 'live', enabled: false, scheduleCron: '0 */4 * * *', config: { url: req.body.url, sources: [] } });
      await app.audit(req, 'connector.create', 'connector', key, null, { url: req.body.url });
      return { key };
    },
  );

  // Additional Airtable tables (key `airtable_*`): same read-only adapter, its own base/table/mapping.
  // The token falls back to the main Airtable connector's token (connectorContext).
  app.post(
    '/api/connectors/airtable',
    {
      config: { auth: ADMINS },
      schema: { body: z.object({ label: z.string().trim().min(2).max(60), baseId: z.string().regex(/^app[A-Za-z0-9]{14}$/), tableId: z.string().trim().min(3).max(80) }) },
    },
    async (req, reply) => {
      const slug = req.body.label.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'table';
      const key = `airtable_${slug}`;
      if (await loadRow(key)) return reply.code(409).send({ error: 'exists', message: 'Une table Airtable porte déjà ce nom.' });
      const config = airtableConfigSchema.parse({ baseId: req.body.baseId, tableId: req.body.tableId, defaultListKey: 'manuel' });
      await app.db.insert(connectors).values({ key, label: `Airtable · ${req.body.label}`, kind: 'builtin', mode: 'live', enabled: false, scheduleCron: '0 */4 * * *', config });
      await app.audit(req, 'connector.create', 'connector', key, null, { baseId: req.body.baseId, tableId: req.body.tableId });
      return { key };
    },
  );

  app.delete('/api/connectors/:key', { config: { auth: ADMINS }, schema: { params: keyParam } }, async (req, reply) => {
    const row = await loadRow(req.params.key);
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Connecteur inconnu.' });
    if (row.kind !== 'mcp' && !row.key.startsWith('airtable_')) return reply.code(400).send({ error: 'builtin', message: 'Un connecteur intégré se désactive, il ne se supprime pas.' });
    await app.db.delete(credentials).where(like(credentials.key, `${row.key}:%`));
    await app.db
      .update(suppressionEntries)
      .set({ removedAt: new Date(), removedReason: `Connecteur ${row.label} supprimé` })
      .where(and(eq(suppressionEntries.source, row.key), sql`${suppressionEntries.removedAt} is null`));
    await app.db.delete(connectors).where(eq(connectors.key, row.key));
    await app.audit(req, 'connector.delete', 'connector', row.key);
    return { ok: true };
  });
};
