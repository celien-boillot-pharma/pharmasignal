import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export * from './schema.js';
export { schema };
export type Db = NodePgDatabase<typeof schema>;

export function createDb(url = process.env.DATABASE_URL): { db: Db; pool: pg.Pool } {
  if (!url) throw new Error('DATABASE_URL is not set (copy .env.example to .env or run `pnpm setup`)');
  // Small pools on Vercel / Supabase (PG_POOL_MAX), 10 elsewhere.
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) || 10 });
  // An idle connection dropped by the network (sleep, Wi-Fi, pooler restart) must not kill the process: pg-pool
  // discards that client and opens a new one on the next query. Without this listener Node throws and exits.
  pool.on('error', (e) => console.warn(`[db] connexion perdue, elle sera rouverte : ${(e as Error).message}`));
  return { db: drizzle(pool, { schema, casing: 'snake_case' }), pool };
}
export * from './scoring-service.js';
export * from './dsl-compiler.js';
export * from './lists-service.js';
export * from './crypto.js';
export * from './rules-service.js';
export * from './sync-service.js';
export * from './catalog-service.js';
export * from './inbound-service.js';
export * from './push-service.js';
export * from './scenario-service.js';
export * from './enrichment-service.js';
export * from './auto-service.js';
export * from './test-artifacts.js';
export * from './proximity-service.js';
export * from './identity-service.js';
export * from './email-check-service.js';
export * from './reference-lists.js';
export * from './crosssell-service.js';
export * from './groupement-service.js';
export * from './growth-service.js';
export * from './hubspot-action-service.js';
