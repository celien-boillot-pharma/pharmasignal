import cronParser from 'cron-parser';
import { and, desc, eq, like, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adapterFor, withDefaultMappings } from '@pg/connectors';
import { connectorContext, connectors, credentials, suppressionEntries, syncRuns, systemState } from '@pg/db';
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
  if (key === 'calendly') return calendlyConfigSchema;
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
      app.db.select().from(systemState).where(eq(systemState.key, 'worker')),
    ]);
    const runByKey = new Map(lastRuns.map((r) => [r.key, r]));
    const w = worker[0];
    return {
      worker: { alive: !!w && Date.now() - w.updatedAt.getTime() < 150_000, lastSeen: w?.updatedAt ?? null },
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
