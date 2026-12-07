import { mkdirSync, writeFileSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import { login, watch } from './helpers';

/** Audit (not a pass/fail test): visits every screen, desktop + mobile, writes a JSON report and screenshots. */
const OUT = process.env.AUDIT_DIR ?? 'e2e-audit';
const STATIC = ['/', '/officines', '/signaux', '/rendez-vous', '/carte', '/listes', '/scenarios', '/envois', '/blacklists', '/cross-sell', '/groupements', '/resultats-growth', '/scoring', '/revue', '/connecteurs', '/admin'];

test.skip(!process.env.AUDIT, 'set AUDIT=1 to run the audit');

test('audit every screen', async ({ page, request }) => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });
  await login(page);
  // Dynamic routes: first organization, list and batch.
  const ids = await page.evaluate(async () => {
    const j = (u: string) => fetch(u).then((r) => r.json());
    const orgs = await j('/api/organizations?page=1&pageSize=10&temperature=hot');
    const lists = await j('/api/lists');
    const batches = await j('/api/push-batches');
    return { org: orgs.rows?.[0]?.id, list: lists?.[0]?.id, batch: batches?.[0]?.id };
  });
  const routes = [...STATIC, ids.org && `/officines/${ids.org}`, ids.list && `/listes/${ids.list}`, ids.batch && `/envois/${ids.batch}`].filter(Boolean) as string[];
  const report: Array<Record<string, unknown>> = [];
  for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of routes) {
      const errors = watch(page);
      const t0 = Date.now();
      await page.goto(route);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(400);
      const ms = Date.now() - t0;
      const m = await measure(page);
      const file = `${vp.name}-${route.replace(/\//g, '_') || 'root'}.png`.replace(/[^a-z0-9_.-]/gi, '');
      await page.screenshot({ path: `${OUT}/${file}`, fullPage: false });
      report.push({ viewport: vp.name, route, ms, errors: [...errors], ...m, screenshot: file });
      page.removeAllListeners('console');
      page.removeAllListeners('pageerror');
      page.removeAllListeners('response');
    }
  }
  writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  void request;
});

async function measure(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflowX = doc.scrollWidth > window.innerWidth + 1;
    const wide = overflowX
      ? [...document.querySelectorAll<HTMLElement>('body *')]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(el).position !== 'fixed')
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`)
      : [];
    const unnamedButtons = [...document.querySelectorAll('button, a[href]')].filter((b) => !(b.textContent ?? '').trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length;
    const skeletons = document.querySelectorAll('.skeleton').length;
    const h1 = document.querySelector('h1')?.textContent ?? null;
    return { overflowX, wide, unnamedButtons, skeletons, h1 };
  });
}
