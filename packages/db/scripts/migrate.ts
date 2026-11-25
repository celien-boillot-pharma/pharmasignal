import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '../src/index.js';

const MIGRATION_LOCK = 734_221;

export async function runMigrations(): Promise<void> {
  const { db, pool } = createDb();
  try {
    await db.execute(sql`select pg_advisory_lock(${MIGRATION_LOCK})`);
    for (const ext of ['pg_trgm', 'unaccent', 'citext']) {
      await db.execute(sql.raw(`create extension if not exists ${ext}`));
    }
    await migrate(db, { migrationsFolder: resolve(import.meta.dirname, '../drizzle') });
    await db.execute(sql`select pg_advisory_unlock(${MIGRATION_LOCK})`);
    console.log('Migrations applied.');
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runMigrations();
