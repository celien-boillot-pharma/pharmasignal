import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

/** Integration tests use the local dev database from ../../.env. They never call external services. */
function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n')) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2];
    }
  } catch {
    /* no .env → DB tests are skipped */
  }
  return out;
}

export default defineConfig({ test: { env: loadEnv(), fileParallelism: false, testTimeout: 20_000 } });
