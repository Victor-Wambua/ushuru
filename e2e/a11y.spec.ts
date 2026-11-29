import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, freshDemo, signInAs, signOut, test } from './fixtures.ts';
import { VIEWS } from './views.ts';

interface Row {
  view: string;
  width: number;
  scheme: string;
  violations: { id: string; impact: string | null; nodes: number }[];
}

test('axe: no serious or critical violation on any view at 320 and 1440, light and dark', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await freshDemo(page);
  const rows: Row[] = [];
  const roles = [...new Set(VIEWS.map((v) => v.as))];
  for (const role of roles) {
    if (role) await signInAs(page, role);
    for (const view of VIEWS.filter((v) => v.as === role)) {
      for (const width of [320, 1440]) {
        for (const scheme of ['light', 'dark'] as const) {
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto(`/#${view.hash}`);
          await expect(page.locator('#page-title')).toBeVisible({ timeout: 60_000 });
          const r = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          rows.push({
            view: view.name,
            width,
            scheme,
            violations: r.violations.map((x) => ({
              id: x.id,
              impact: x.impact ?? null,
              nodes: x.nodes.length,
            })),
          });
        }
      }
    }
    if (role) await signOut(page);
  }
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(
    'docs/evidence/axe-results.json',
    `${JSON.stringify({ runs: rows.length, rows }, null, 2)}\n`,
  );
  const bad = rows.flatMap((r) =>
    r.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${r.view} ${r.width} ${r.scheme}: ${v.id}`),
  );
  expect(bad).toEqual([]);
});
