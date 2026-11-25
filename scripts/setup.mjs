// Creates .env from .env.example with random local secrets (idempotent).
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) {
  console.log('.env already exists — nothing to do.');
  process.exit(0);
}
const dbPassword = randomBytes(18).toString('base64url');
const env = readFileSync('.env.example', 'utf8')
  .replace('postgres:CHANGE_ME@', `postgres:${dbPassword}@`)
  .replace('MASTER_KEY=CHANGE_ME', `MASTER_KEY=${randomBytes(32).toString('base64')}`)
  .replace('SEED_ADMIN_PASSWORD=CHANGE_ME', `SEED_ADMIN_PASSWORD=${randomBytes(15).toString('base64url')}`);
writeFileSync('.env', env, { mode: 0o600 });
console.log('.env created with random local secrets.');
