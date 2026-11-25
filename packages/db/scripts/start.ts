/**
 * Local PostgreSQL (development only) via embedded-postgres: no Docker, no admin rights.
 * Data lives in <repo>/.data/pg. Production uses the `postgres` service of infra/docker-compose.yml.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const url = new URL(process.env.DATABASE_URL ?? '');
const dataDir = resolve(import.meta.dirname, '../../../.data/pg');
const dbName = url.pathname.slice(1);

const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  port: Number(url.port),
  persistent: true,
  onLog: () => {},
});

if (!existsSync(resolve(dataDir, 'PG_VERSION'))) {
  console.log('Initialising local PostgreSQL in .data/pg …');
  await server.initialise();
}
await server.start();
try {
  await server.createDatabase(dbName);
  console.log(`Database "${dbName}" created.`);
} catch {
  /* already exists */
}
console.log(`PostgreSQL ready on 127.0.0.1:${url.port} (database "${dbName}"). Ctrl+C to stop.`);

const stop = async (): Promise<void> => {
  await server.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
