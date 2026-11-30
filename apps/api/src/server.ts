import { createDb, ensureCatalogConnectors, ensureReferenceData } from '@pg/db';
import { buildApp } from './app.js';
import { loadEnv } from './env.js';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
await ensureCatalogConnectors(db);
await ensureReferenceData(db);
const app = await buildApp(env, db);

const shutdown = async (): Promise<void> => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: env.API_PORT, host: env.API_HOST });
