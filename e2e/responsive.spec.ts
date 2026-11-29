import { expect, freshDemo, signInAs, signOut, test } from './fixtures.ts';
import { VIEWS, WIDTHS } from './views.ts';

test('no horizontal scroll, and no figure breaks across lines, at any width in the matrix', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await freshDemo(page);
  const roles = [...new Set(VIEWS.map((v) => v.as))];
  const problems: string[] = [];
  for (const role of roles) {
    if (role) await signInAs(page, role);
    for (const view of VIEWS.filter((v) => v.as === role)) {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/#${view.hash}`);
        await expect(page.locator('#page-title')).toBeVisible({ timeout: 60_000 });
        const r = await page.evaluate(() => {
          const out: string[] = [];
          const doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth + 1)
            out.push(`horizontal scroll ${doc.scrollWidth} > ${doc.clientWidth}`);
          for (const el of document.querySelectorAll<HTMLElement>(
            '.nowrap, .num, .figure-value, .strip dd, .stall-fee, .heat',
          )) {
            if (!el.offsetParent) continue;
            // Count the distinct lines the element's own text occupies: more than one means a figure was split.
            const tops = new Set<number>();
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const rect of range.getClientRects())
                if (rect.width > 0) tops.add(Math.round(rect.top / 4));
            }
            if (tops.size > 1) out.push(`figure wraps: "${el.textContent?.trim().slice(0, 30)}"`);
          }
          return out;
        });
        for (const p of r) problems.push(`${view.name} @${width}: ${p}`);
      }
    }
    if (role) await signOut(page);
  }
  expect(problems).toEqual([]);
});

test('the collector round is usable one-handed at 360 px: 48 px rows, nothing clipped', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await signInAs(page, 'neema');
  const rows = page.locator('button.stall');
  await expect(rows.first()).toBeVisible();
  const heights = await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(48);
  const clipped = await rows.evaluateAll(
    (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length,
  );
  expect(clipped).toBe(0);
});

test('the demo banner is one line on a phone and the first screen shows the product', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/');
  const bar = await page.locator('.demo-bar').boundingBox();
  expect(bar?.height ?? 999).toBeLessThanOrEqual(56);
  await expect(
    page.getByRole('heading', { name: 'Pay a market stall fee, or check a receipt' }),
  ).toBeInViewport();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible();
});

test('200 % text size does not hide content or push the page sideways', async ({ page }) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await signInAs(page, 'neema');
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.locator('button.stall').first()).toBeVisible();
});
