import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Db } from '@pg/db';
import type { Env } from './env.js';
import { authPlugin } from './plugins/auth.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { insightRoutes } from './routes/insights.js';
import { organizationRoutes } from './routes/organizations.js';
import { crossSellRoutes } from './routes/crosssell.js';
import { crossSellHubspotRoutes } from './routes/crosssell-hubspot.js';
import { groupementRoutes } from './routes/groupements.js';
import { growthRoutes } from './routes/growth.js';
import { scoringRoutes } from './routes/scoring.js';
import { listRoutes } from './routes/lists.js';
import { pushRoutes } from './routes/pushes.js';
import { extraRoutes } from './routes/extras.js';
import { connectorRoutes } from './routes/connectors.js';
import { meetingRoutes } from './routes/meetings.js';
import { scenarioRoutes } from './routes/scenarios.js';
import { enrichmentRoutes } from './routes/enrichment.js';

export async function buildApp(env: Env, db: Db, opts: { logger?: boolean; loginRateMax?: number } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: env.NODE_ENV === 'production' ? 'info' : 'debug',
            // No personal data / secrets in logs.
            redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
          },
    trustProxy: env.NODE_ENV === 'production',
    bodyLimit: 1_000_000,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', db);
  app.decorate('loginRateMax', opts.loginRateMax ?? 10);

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: env.NODE_ENV === 'production',
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await app.register(authPlugin, { webOrigin: env.WEB_ORIGIN, secureCookies: env.NODE_ENV === 'production' });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if ((err as { validation?: unknown }).validation || err.code === 'FST_ERR_VALIDATION') {
      return reply.code(400).send({ error: 'validation', message: 'Requête invalide.', details: err.message });
    }
    if (err.statusCode === 429) return reply.code(429).send({ error: 'rate_limited', message: 'Trop de requêtes, réessayez dans un instant.' });
    req.log.error(err);
    return reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 500).send({ error: 'internal', message: 'Erreur interne.' });
  });

  app.get('/health', async () => {
    await db.execute(sql`select 1`);
    return { status: 'ok', db: 'ok', time: new Date().toISOString() };
  });

  await app.register(authRoutes);
  await app.register(organizationRoutes);
  await app.register(insightRoutes);
  await app.register(scoringRoutes);
  await app.register(adminRoutes, { env });
  await app.register(listRoutes);
  await app.register(pushRoutes, { env });
  await app.register(extraRoutes, { env });
  await app.register(connectorRoutes, { env });
  await app.register(meetingRoutes, { env });
  await app.register(scenarioRoutes, { env });
  await app.register(enrichmentRoutes, { env });
  await app.register(crossSellRoutes, { env });
  await app.register(crossSellHubspotRoutes, { env });
  await app.register(groupementRoutes, { env });
  await app.register(growthRoutes, { env });

  return app;
}
