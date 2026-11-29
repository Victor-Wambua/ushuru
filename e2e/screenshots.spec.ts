import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import {
  closeSheet,
  expect,
  freshDemo,
  openFirstUnpaid,
  recordCash,
  signInAs,
  signOut,
  test,
} from './fixtures.ts';

const DIR = 'docs/screenshots';
const SCHEMES = ['light', 'dark'] as const;
const CORE_WIDTHS = [320, 390, 768, 1440];
const ROUND_WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];

async function shoot(page: Page, name: string, widths: number[], height = 900): Promise<void> {
  for (const width of widths)
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.waitForTimeout(150);
      await page.screenshot({
        path: `${DIR}/${name}-${width}-${scheme}.png`,
        animations: 'disabled',
      });
    }
}

test('screenshots of every core view, in light and dark, at the matrix widths', async ({
  page,
}) => {
  test.setTimeout(900_000);
  mkdirSync(DIR, { recursive: true });
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 900 });

  for (const [name, hash] of [
    ['home', '/'],
    ['pay', '/pay'],
    ['verify', '/verify'],
    ['signin', '/signin'],
  ] as const) {
    await page.goto(`/#${hash}`);
    await expect(page.locator('#page-title')).toBeVisible();
    await shoot(page, name, CORE_WIDTHS);
  }

  // States: first use (sign in with an error), nothing found, a double charge refused.
  await page.goto('/#/signin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This field is required.').first()).toBeVisible();
  await shoot(page, 'state-form-error', [390]);
  await page.goto('/#/verify');
  await page.getByLabel('Receipt code').fill('SKU-000001-00000000');
  await page.getByRole('button', { name: 'Check the code' }).click();
  await expect(page.getByRole('heading', { name: 'No receipt matches this code' })).toBeVisible();
  await shoot(page, 'state-verify-not-found', [390, 1440]);

  // The collector's round.
  await signInAs(page, 'neema');
  await expect(page.locator('button.stall').first()).toBeVisible();
  await shoot(page, 'round', ROUND_WIDTHS, 800);
  await page.getByRole('button', { name: /^All stalls/ }).click();
  await shoot(page, 'round-all', [390, 1440], 800);
  await page.getByRole('button', { name: /^Unpaid/ }).click();

  await openFirstUnpaid(page);
  await shoot(page, 'stall-sheet', [390, 1440], 800);
  await page.getByRole('button', { name: 'Send an M-Pesa prompt' }).click();
  await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();
  await shoot(page, 'state-confirming', [390]);
  await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await shoot(page, 'state-paid-receipt', [390, 1440], 900);
  await closeSheet(page);

  await openFirstUnpaid(page);
  await recordCash(page);
  await expect(page.getByTestId('receipt-code').first()).toBeVisible();
  const code = ((await page.getByTestId('receipt-code').first().textContent()) as string).trim();
  await closeSheet(page);

  await page.getByLabel('No signal: keep my entries on this phone').check();
  await openFirstUnpaid(page);
  await recordCash(page);
  await page.getByRole('button', { name: /^All stalls/ }).click();
  await shoot(page, 'state-offline-queued', [390], 800);
  await page.getByLabel('No signal: keep my entries on this phone').uncheck();
  await expect(page.getByText('not yet submitted')).toHaveCount(0, { timeout: 20_000 });

  await page.goto('/#/endofday');
  await expect(page.locator('#page-title')).toBeVisible();
  await shoot(page, 'endofday', [390, 1440]);
  await signOut(page);

  // The public receipt page for the cash receipt just made.
  await page.goto(`/#/verify/${encodeURIComponent(code)}`);
  await expect(page.getByText('This receipt is genuine')).toBeVisible();
  await shoot(page, 'verify-result', CORE_WIDTHS, 1000);
  await page.emulateMedia({ media: 'print', colorScheme: 'light' });
  await page.setViewportSize({ width: 800, height: 1000 });
  await page.screenshot({ path: `${DIR}/print-receipt.png` });
  await page.emulateMedia({ media: 'screen' });

  // Supervisor, officer, auditor.
  await signInAs(page, 'zawadi');
  for (const [name, hash] of [
    ['dashboard', '/dashboard'],
    ['dashboard-week', '/dashboard?view=week'],
    ['dashboard-month', '/dashboard?view=month'],
    ['banking', '/banking'],
    ['exceptions', '/exceptions'],
    ['setup', '/setup'],
  ] as const) {
    await page.goto(`/#${hash}`);
    await expect(page.locator('#page-title')).toBeVisible();
    await shoot(page, name, CORE_WIDTHS);
  }
  await signOut(page);
  await signInAs(page, 'baraka');
  await page.goto('/#/records');
  await expect(page.getByText('Every check passes.')).toBeVisible();
  await shoot(page, 'records', [390, 1440]);
});
