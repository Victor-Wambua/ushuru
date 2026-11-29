import {
  closeSheet,
  expect,
  freshDemo,
  HOME,
  openFirstUnpaid,
  recordCash,
  signInAs,
  signOut,
  test,
} from './fixtures.ts';

test.describe('core flows (the guided path)', () => {
  test.beforeEach(async ({ page, hosts }) => {
    void hosts;
    await freshDemo(page);
  });

  test('collector: round, prompt with "confirming" then paid, cash, receipt, offline hold', async ({
    page,
    errors,
  }) => {
    await signInAs(page, 'neema');
    await expect(page).toHaveURL(/#\/round/);
    await expect(page.getByRole('heading', { name: 'Collector round', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: /^All stalls/ }).click();
    await expect(page.locator('button.stall[data-state="paid"]').first()).toBeVisible();
    await page.getByRole('button', { name: /^Unpaid/ }).click();

    // A prompt: the amount is shown and not editable; it says confirming before it says paid.
    const mpesaBefore = await page.locator('.strip dd').nth(1).textContent();
    const prompted = await openFirstUnpaid(page);
    await expect(page.getByTestId('fee')).toContainText('KES');
    await expect(page.getByRole('dialog').getByRole('spinbutton')).toHaveCount(0);
    await page.getByRole('button', { name: 'Send an M-Pesa prompt' }).click();
    await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    expect(
      ((await page.getByTestId('receipt-code').first().textContent()) as string).trim(),
    ).toMatch(/^SKU-\d{6}-[0-9A-Z]{8}$/);
    // Rule: after Paid, the figures behind the sheet already show the new payment.
    await expect(page.locator('.strip dd').nth(1)).not.toHaveText(mpesaBefore ?? '');
    await closeSheet(page);
    await page.getByRole('button', { name: /^All stalls/ }).click();
    await expect(page.locator(`button.stall[data-stall="${prompted}"]`)).toHaveAttribute(
      'data-state',
      'paid',
    );

    // Cash: needs a confirmation that names the amount.
    await page.getByRole('button', { name: /^Unpaid/ }).click();
    await openFirstUnpaid(page);
    await recordCash(page);
    await expect(page.getByTestId('receipt-code').first()).toBeVisible({ timeout: 15_000 });
    await closeSheet(page);

    // No signal: the entry is kept on the phone, shown as not yet submitted, and sent when the hold is lifted.
    await page.getByLabel('No signal: keep my entries on this phone').check();
    await page.getByRole('button', { name: /^Unpaid/ }).click();
    const queued = (await page
      .locator('button.stall[data-state="unpaid"]')
      .first()
      .getAttribute('data-stall')) as string;
    await page.locator(`button.stall[data-stall="${queued}"]`).click();
    await recordCash(page);
    await page.getByRole('button', { name: /^All stalls/ }).click();
    await expect(page.locator(`button.stall[data-stall="${queued}"]`)).toHaveAttribute(
      'data-state',
      'queued',
    );
    await expect(page.getByText('1 entry not yet submitted')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /^All stalls/ }).click();
    await expect(page.getByText('1 entry not yet submitted')).toBeVisible();
    await page.getByLabel('No signal: keep my entries on this phone').uncheck();
    await expect(page.locator(`button.stall[data-stall="${queued}"]`)).toHaveAttribute(
      'data-state',
      'paid',
      { timeout: 20_000 },
    );
    expect(errors).toEqual([]);
  });

  test('verify, the QR, and the double charge: anyone can check a receipt, and the same stall is refused', async ({
    page,
    context,
  }) => {
    await signInAs(page, 'neema');
    const stall = await openFirstUnpaid(page);
    await recordCash(page);
    await expect(page.getByTestId('receipt-code').first()).toBeVisible();
    const code = ((await page.getByTestId('receipt-code').first().textContent()) as string).trim();
    await expect(page.getByRole('img', { name: /QR code/ }).first()).toBeVisible();

    const visitor = await context.newPage();
    await visitor.goto('/#/verify');
    await visitor.getByLabel('Receipt code').fill(code.toLowerCase());
    await visitor.getByRole('button', { name: 'Check the code' }).click();
    await expect(visitor.getByText('This receipt is genuine')).toBeVisible();
    await expect(visitor.getByText(`${stall},`).first()).toBeVisible();
    await expect(visitor.locator('body')).not.toContainText(/0700|2547\d/);

    await visitor.goto('/#/verify');
    await visitor
      .getByLabel('Receipt code')
      .fill(code.slice(0, -1) + (code.endsWith('0') ? '1' : '0'));
    await visitor.getByRole('button', { name: 'Check the code' }).click();
    await expect(
      visitor.getByRole('heading', { name: 'No receipt matches this code' }),
    ).toBeVisible();

    await visitor.goto(`/#/pay?market=SKU&stall=${stall}`);
    await expect(
      visitor.getByText(/Not available: Stall .* is already paid for/).first(),
    ).toBeVisible();
    await expect(visitor.getByRole('radio', { name: /Daily fee/ })).toBeDisabled();
  });

  test('the example under the stall box names a stall that exists, in every market', async ({
    page,
  }) => {
    await freshDemo(page);
    await page.goto('/#/pay');
    const market = page.getByLabel('Market');
    const stall = page.getByLabel('Stall number');
    await expect(market.locator('option')).toHaveCount(3, { timeout: 60_000 });
    const codes = await market
      .locator('option')
      .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    expect(codes.length).toBeGreaterThanOrEqual(3);
    for (const code of codes) {
      await market.selectOption(code);
      const hint = (await page.locator('.hint').first().textContent()) as string;
      const example = /like ([A-Z]\d+)/.exec(hint)?.[1];
      expect(example, `a stall is named for ${code}`).toBeTruthy();
      await stall.fill(example as string);
      await page.getByRole('button', { name: 'See the fee' }).click();
      await expect(page.getByText(/KES\s?\d/).first()).toBeVisible();
      await expect(page.getByText('There is no such stall')).toHaveCount(0);
      await page.reload();
    }
  });

  test('trader pays without a collector and gets a receipt with a code and a QR', async ({
    page,
  }) => {
    await signInAs(page, 'neema');
    const free = (await page
      .locator('button.stall[data-state="unpaid"]')
      .nth(2)
      .getAttribute('data-stall')) as string;
    await signOut(page);
    await page.goto(`/#/pay?market=SKU&stall=${free}`);
    await page.getByLabel('Phone to send the prompt to').fill('0712 345 678');
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('receipt-code').first()).toHaveText(/^SKU-\d{6}-[0-9A-Z]{8}$/);
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  });

  test('supervisor: expected against collected, a cash variance with a reason, and closing the day', async ({
    page,
  }) => {
    await signInAs(page, 'neema');
    await openFirstUnpaid(page);
    await recordCash(page);
    await expect(page.getByTestId('receipt-code').first()).toBeVisible();
    await closeSheet(page);
    await signOut(page);

    await signInAs(page, 'zawadi');
    await expect(page).toHaveURL(/#\/dashboard/);
    await expect(page.getByTestId('expected')).toContainText('KES');
    await expect(page.getByTestId('collected')).toContainText('KES');
    await expect(page.getByTestId('rate')).toContainText('%');
    await expect(page.getByRole('heading', { name: 'By collector' })).toBeVisible();

    await page.getByRole('link', { name: /Cash waiting to be banked/ }).click();
    await expect(page.getByRole('heading', { name: 'Cash banking', level: 1 })).toBeVisible();
    await page
      .getByRole('button', { name: /Record banking: Neema/ })
      .last()
      .click();
    const dlg = page.getByRole('dialog', { name: 'Record banking' });
    const expected = Number((await dlg.getByLabel('Banked (KES)').inputValue()).replace(/\D/g, ''));
    await dlg.getByLabel('Banked (KES)').fill(String(expected - 10));
    await dlg.getByLabel('Bank slip reference').fill('E2E-SLIP-001');
    await dlg.getByRole('button', { name: 'Record banking' }).click();
    await expect(dlg.getByText(/Write the reason/)).toBeVisible();
    await dlg.getByLabel('Reason for the difference').fill('Change given out of the float');
    await dlg.getByRole('button', { name: 'Record banking' }).click();
    await expect(page.getByRole('cell', { name: /Short by KES 10/ })).toBeVisible();

    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.getByRole('button', { name: 'Close this day' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close this day' }).click();
    await page.getByLabel(/Why is the day closed/).fill('Demo: collectors did not sign off');
    await page.getByRole('dialog').getByRole('button', { name: 'Close this day' }).click();
    await expect(page.getByRole('heading', { name: /Market day report/ })).toBeVisible();
    await expect(page.getByText('Frozen when it was closed')).toBeVisible();
  });

  test('officer: decides an exception with a note, and the audit log shows it', async ({
    page,
  }) => {
    await signInAs(page, 'baraka');
    await page.getByRole('link', { name: 'To decide', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Items for a person to decide', level: 1 }),
    ).toBeVisible();
    await page
      .locator('article.item[data-kind="overpayment"]')
      .first()
      .getByRole('button', { name: 'Decide' })
      .click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('What do you decide?').selectOption('refund');
    await dlg.getByRole('button', { name: 'Decide' }).click();
    await expect(dlg.getByText('This field is required.')).toBeVisible();
    await dlg.getByLabel(/Why\?/).fill('Returned to the trader');
    await dlg.getByRole('button', { name: 'Decide' }).click();
    await expect(page.getByText('Decision recorded.').first()).toBeVisible();
    await page.getByRole('link', { name: 'Records' }).click();
    await expect(page.getByText('Every check passes.')).toBeVisible();
    await page.getByText(/Show the last \d+ entries/).click();
    await expect(page.getByRole('cell', { name: 'exception.resolve' }).first()).toBeVisible();
  });

  test('Reset demo (behind Details) restores the seeded state', async ({ page }) => {
    await signInAs(page, 'neema');
    const before = (await page.getByRole('button', { name: /^Unpaid/ }).textContent()) as string;
    await openFirstUnpaid(page);
    await recordCash(page);
    await closeSheet(page);
    await expect(page.getByRole('button', { name: /^Unpaid/ })).not.toHaveText(before);
    await page.getByRole('button', { name: 'Details' }).click();
    await page.getByRole('button', { name: 'Reset demo' }).click();
    // The page clears its saved state, shows the home page and reloads; wait for the reload itself,
    // or the next sign-in can start on the page that is about to be thrown away.
    await Promise.all([
      page.waitForEvent('load', { timeout: 60_000 }),
      page.getByRole('dialog').getByRole('button', { name: 'Reset demo' }).click(),
    ]);
    await expect(page.getByRole('heading', { name: HOME })).toBeVisible({ timeout: 60_000 });
    await signInAs(page, 'neema');
    await expect(page.getByRole('button', { name: /^Unpaid/ })).toHaveText(before);
  });
});
