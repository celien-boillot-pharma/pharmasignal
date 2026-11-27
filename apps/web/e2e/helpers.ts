import { expect, type Page } from '@playwright/test';

export const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@pharmagreen.local';
export const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? '';

export async function login(page: Page) {
  await page.goto('/');
  const pwd = page.locator('input[type=password]');
  await Promise.race([pwd.waitFor({ timeout: 10_000 }), page.getByRole('navigation', { name: 'Navigation principale' }).waitFor({ timeout: 10_000 })]).catch(() => {});
  if (await pwd.isVisible().catch(() => false)) {
    await page.locator('input[type=email]').fill(ADMIN_EMAIL);
    await pwd.fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /se connecter|connexion/i }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible({ timeout: 15_000 });
}

/** Collects console errors and failed API calls while a test runs. */
export function watch(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/createRoot\(\) on a container|Download the React DevTools/.test(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return errors;
}
