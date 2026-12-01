import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { createDb, ensureCatalogConnectors, ensureReferenceData } from '@pg/db';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';

/**
 * Vercel Function entry (ADR 0017). The same Fastify app as `server.ts`, built once per instance (Fluid compute reuses
 * instances between requests) and fed the raw Node request — the pattern from Fastify's « Serverless » guide.
 * Migrations are NOT run here: they run from the deploy machine (`pnpm db:migrate`) before a release.
 */
let appPromise: Promise<FastifyInstance> | null = null;

async function init(): Promise<FastifyInstance> {
  const env = loadEnv();
  const { db } = createDb(env.DATABASE_URL);
  await ensureCatalogConnectors(db);
  await ensureReferenceData(db);
  const app = await buildApp(env, db);
  await app.ready();
  return app;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  appPromise ??= init().catch((e: unknown) => {
    appPromise = null; // retry the cold start on the next request
    throw e;
  });
  const app = await appPromise;
  app.server.emit('request', req, res);
}
