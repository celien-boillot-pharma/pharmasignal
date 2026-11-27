import { defineConfig } from '@playwright/test';

/** E2E against the local dev servers (db + api + web must be running: see README). */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalSetup: './e2e/setup.ts',
  globalTeardown: './e2e/teardown.ts',
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173', storageState: 'e2e/.auth/admin.json', trace: 'retain-on-failure', locale: 'fr-FR', timezoneId: 'Europe/Paris' },
});
