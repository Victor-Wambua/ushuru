import { test as base, expect, type Page } from '@playwright/test';

/** Hosts the page may never reach in tests: the live M-Pesa gateways. CI never calls a live gateway. */
export const BLOCKED = ['workers.dev'];

export const PIN = '246810';

export const test = base.extend<{ hosts: Set<string>; errors: string[] }>({
  hosts: async ({ page }, use) => {
    const hosts = new Set<string>();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      hosts.add(url.host);
      if (BLOCKED.some((b) => url.host.endsWith(b))) return route.abort('blockedbyclient');
      return route.continue();
    });
    await use(hosts);
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
    await use(errors);
  },
});

export { expect };

export const HOME = 'Pay a market stall fee, or check a receipt';

/**
 * A visit that starts from the seeded demo: browser storage cleared, then a screen that needs data opened, so the
 * database engine (loaded on demand) has started and the sample data is seeded.
 */
export async function freshDemo(page: Page): Promise<void> {
  await page.goto('/#/signin');
  await page.waitForFunction(
    () => performance.getEntriesByName('ush:data-ready').length > 0,
    null,
    { timeout: 90_000 },
  );
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase('ushuru-demo');
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible({ timeout: 60_000 });
}

export async function signInAs(page: Page, username: string): Promise<void> {
  await page.goto('/#/signin');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('#page-title')).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
}

/** Open the stall at the top of the unpaid list and return its number. */
export async function openFirstUnpaid(page: Page, nth = 0): Promise<string> {
  const row = page.locator('button.stall[data-state="unpaid"]').nth(nth);
  await expect(row).toBeVisible();
  const no = (await row.getAttribute('data-stall')) as string;
  await row.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  return no;
}

/** Record cash for the stall that is open in the sheet, through the confirmation. */
export async function recordCash(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Record cash', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Record cash?' });
  await expect(confirm).toContainText('Only do this when the cash is in your hand');
  await confirm.getByRole('button', { name: 'Record cash' }).click();
}

export async function closeSheet(page: Page): Promise<void> {
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Close', exact: true })
    .first()
    .click();
}
