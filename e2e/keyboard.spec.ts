import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the skip link, the nav and a dialog work with the keyboard alone', async ({ page }) => {
  await freshDemo(page);
  await page.reload();
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeAttached();
  const first = await page.evaluate(() =>
    document.querySelector<HTMLElement>('a[href], button')?.textContent?.trim(),
  );
  expect(first).toBe('Skip to content');
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();

  await signInAs(page, 'neema');
  const row = page.locator('button.stall[data-state="unpaid"]').first();
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row).toBeFocused();
});

test('a form shows its error next to the field and puts focus there', async ({ page }) => {
  await freshDemo(page);
  await page.goto('/#/signin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Username')).toBeFocused();
  await expect(page.getByText('This field is required.').first()).toBeVisible();
});

test('the receipt check works from the keyboard and Enter submits it', async ({ page }) => {
  await freshDemo(page);
  await page.goto('/#/verify');
  await page.getByLabel('Receipt code').fill('SKU-000001-00000000');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'No receipt matches this code' })).toBeVisible();
});
