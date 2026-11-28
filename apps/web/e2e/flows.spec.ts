import { expect, test } from '@playwright/test';
import { login, watch } from './helpers';

/**
 * Key user journeys, end to end, on the local demo data (CLAUDE.md §13). Everything runs in simulation
 * (LEMLIST_DRY_RUN); what a test creates is named « Test t… » / « Sc t… » and purged by the global teardown.
 */
const RUN = `t${Date.now()}`;

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('rejects a wrong password with a generic message', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: undefined });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.locator('input[type=email]').fill('inconnu@pharmagreen.local');
  await page.locator('input[type=password]').fill('mauvais-mot-de-passe');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByText(/identifiants|incorrect|invalide/i)).toBeVisible();
  await ctx.close();
});

test('dashboard shows what to do today and opens a hot lead', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /^Bonjour/ })).toBeVisible();
  await expect(page.getByText('Leads chauds à traiter').first()).toBeVisible();
  await page.locator('section[aria-label="Aujourd’hui"] + div a[href^="/officines/"]').first().click();
  await expect(page.getByText('Score et explication')).toBeVisible();
  expect(errors).toEqual([]);
});

test('command palette finds a pharmacy and keyboard shortcuts navigate', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByPlaceholder('Officine, ville, FINESS… ou une action');
  await expect(input).toBeVisible();
  await input.fill('Soleil');
  await expect(page.getByRole('option').filter({ hasText: /Soleil/ }).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/officines\/[0-9a-f-]{36}/);
  await page.keyboard.press('Escape');
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(page).toHaveURL(/\/signaux$/);
});

test('pharmacies table filters by temperature and sorts', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/officines?temperature=hot');
  await expect(page.getByText(/officines? correspond/)).toBeVisible();
  await page.getByRole('button', { name: 'Fit' }).click();
  await expect(page).toHaveURL(/sort=fit/);
  expect(errors).toEqual([]);
});

test('list → batch → human review → approve → simulated push', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/listes');
  await page.getByRole('button', { name: 'Nouvelle liste' }).click();
  await page.getByPlaceholder('Ex. Nouveaux titulaires Rhône-Alpes').fill(`Test ${RUN}`);
  await page.getByRole('button', { name: /Condition/ }).first().click();
  // The new condition (temperature) is preselected: the live preview appears at once.
  await expect(page.getByText('officines correspondent')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Créer la liste' }).click();
  await expect(page.getByRole('heading', { name: `Test ${RUN}` })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Préparer un envoi' }).click();
  await page.getByRole('dialog').locator('select').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Préparer pour revue' }).click();
  await expect(page).toHaveURL(/\/envois\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: /^Valider \(\d+\)$/ })).toBeVisible();
  // Exclude one contact, then approve and push (simulation).
  const validate = page.getByRole('button', { name: /^Valider \(\d+\)$/ });
  const before = Number((await validate.innerText()).match(/\d+/)![0]);
  await page.getByRole('checkbox', { name: 'Inclure ce contact', checked: true }).first().click();
  await expect(validate).toHaveText(`Valider (${before - 1})`);
  await page.getByRole('button', { name: /^Valider \(\d+\)$/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Valider' }).click();
  await expect(page.getByRole('button', { name: /Lancer l’envoi \(simulation\)/ })).toBeVisible();
  await page.getByRole('button', { name: /Lancer l’envoi \(simulation\)/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Lancer' }).click();
  await expect(page.getByText(/Simulation terminée/)).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('scenario in shadow mode: create from a template, run, read the journal', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/scenarios');
  await page.getByRole('button', { name: /Nouvelle officine/ }).click();
  const name = page.getByPlaceholder('Ex. Nouveau titulaire très chaud');
  await name.fill(`Sc ${RUN}`);
  await page.getByRole('button', { name: 'Créer le scénario' }).click();
  const card = page.locator('div', { hasText: `Sc ${RUN}` }).filter({ has: page.getByRole('button', { name: 'Exécuter' }) }).last();
  await card.getByRole('button', { name: 'Exécuter' }).click();
  await expect(page.getByText(/auraient été traitées|correspondent/).first()).toBeVisible();
  await card.getByRole('button', { name: 'Journal' }).click();
  await expect(page.getByRole('dialog').getByText(/Journal/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('scoring: changing a weight previews the impact without saving', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/scoring');
  await expect(page.getByRole('heading', { name: 'Scoring' })).toBeVisible();
  const num = page.locator('input[type=number]').first();
  await num.fill(String(Number(await num.inputValue()) + 5));
  await expect(page.getByText(/changeraient|impact|aperçu/i).first()).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('every main screen renders without errors', async ({ page }) => {
  const errors = watch(page);
  for (const [path, heading] of [
    ['/signaux', 'Signaux'], ['/rendez-vous', 'Rendez-vous'], ['/carte', 'Carte'], ['/blacklists', 'Blacklists'], ['/revue', 'Revue d’identité'],
    ['/connecteurs', 'Connecteurs'], ['/admin', 'Administration'], ['/envois', 'Envois'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('manual blacklist: add from the table with a reason, then remove it with a justification', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/officines?q=Soleil');
  await page.getByRole('checkbox').nth(1).check();
  await page.getByRole('button', { name: /Blacklister \(1\)/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajouter à une blacklist' });
  await dialog.getByLabel('Blacklist').selectOption({ label: 'Ajout manuel' });
  await dialog.getByLabel('Raison (obligatoire)').fill(`E2E ${RUN}`);
  await dialog.getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog).toBeHidden();
  await page.goto('/blacklists');
  await page.getByPlaceholder('Officine, ville, email…').fill('Soleil');
  const row = page.getByRole('row').filter({ hasText: `E2E ${RUN}` });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Retirer' }).click();
  const rm = page.getByRole('dialog', { name: 'Retirer de la blacklist' });
  await rm.getByLabel(/Justification/).fill('Test automatique terminé');
  await rm.getByRole('button', { name: 'Retirer' }).click();
  await expect(row).toBeHidden();
  expect(errors).toEqual([]);
});

test('connector panel, theme switch and mobile navigation', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/connecteurs');
  await page.getByRole('button', { name: /^Calendly/ }).first().click();
  await expect(page.getByRole('tab', { name: 'Ce qu’il alimente' })).toBeVisible();
  await page.keyboard.press('Escape');
  const html = page.locator('html');
  const before = await html.getAttribute('class');
  await page.getByRole('button', { name: 'Changer de thème' }).click();
  await expect(html).not.toHaveAttribute('class', before ?? '');
  await page.getByRole('button', { name: 'Changer de thème' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
  await page.getByRole('link', { name: 'Rendez-vous' }).last().click();
  await expect(page.getByRole('heading', { name: 'Rendez-vous', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});
