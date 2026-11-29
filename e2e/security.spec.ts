import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the page contacts only its own host, and sets a strict content policy', async ({
  page,
  hosts,
}) => {
  await freshDemo(page);
  await page.goto('/#/verify');
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toMatch(/script-src 'self' 'wasm-unsafe-eval'/);
  expect(csp).toMatch(/object-src 'none'/);
  const external = [...hosts].filter((h) => !h.startsWith('localhost'));
  expect(external).toEqual([]);
});

test('a trader name that looks like markup is shown as text and never runs', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'baraka');
  await page.goto('/#/setup');
  await page.locator('summary', { hasText: 'Register a stall' }).click();
  const form = page.getByRole('form', { name: 'Register a stall' });
  await form.getByLabel('Stall number').fill('A99');
  await form.getByLabel('Trader’s first name').fill('<img src=x onerror="window.__xss=1">');
  await form.getByRole('button', { name: 'Register a stall' }).click();
  await expect(page.getByText('Saved.').first()).toBeVisible();
  await page.getByText(/Show all \d+ stalls/).click();
  await expect(page.getByText('<img src=x', { exact: false }).first()).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  expect(await page.locator('main img').count()).toBe(0);
});

test('a collector cannot open a supervisor page, and the server also refuses it', async ({
  page,
}) => {
  await freshDemo(page);
  await signInAs(page, 'neema');
  await page.goto('/#/dashboard');
  await expect(
    page.getByRole('heading', { name: 'Your role cannot open this page.' }),
  ).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/dashboard')).status);
  expect(status).toBe(403);
});
