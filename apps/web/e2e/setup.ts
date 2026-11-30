import { chromium, type FullConfig } from '@playwright/test';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './helpers';

/** Logs in once (the login route is rate-limited on purpose) and stores the session for every test. */
export default async function setup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:5173';
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL });
  await page.goto('/');
  await page.locator('input[type=email]').fill(ADMIN_EMAIL);
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.getByRole('navigation', { name: 'Navigation principale' }).waitFor({ timeout: 20_000 });
  await page.context().storageState({ path: 'e2e/.auth/admin.json' });
  // The journeys run on the fictitious demo pharmacies. Real data alone is not enough (and must not be modified).
  const demo = await page.request.get('/api/organizations?data=demo&pageSize=10');
  const total = demo.ok() ? ((await demo.json()) as { total: number }).total : 0;
  if (!total) {
    await browser.close();
    throw new Error('Données de démo masquées : lancez « pnpm db:demo restore » avant les tests, puis « pnpm db:demo hide » après.');
  }
  await browser.close();
}
