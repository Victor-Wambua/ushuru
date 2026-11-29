// Lighthouse (mobile profile) on the built demo. Needs `npm run build` and `npm run preview` on :4413.
// Usage: CHROME_PATH=... node scripts/lighthouse.mjs   (writes docs/evidence/lighthouse-mobile.json)
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import lighthouse from 'lighthouse';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:4413';
const port = 9333;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: [`--remote-debugging-port=${port}`],
});
const page = await browser.newPage();
await page.goto(`${URL_BASE}/`);
const run = await lighthouse(`${URL_BASE}/`, {
  port,
  output: 'json',
  logLevel: 'error',
  formFactor: 'mobile',
  screenEmulation: { mobile: true, width: 390, height: 844, deviceScaleFactor: 2, disabled: false },
  onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
});
const lhr = run.lhr;
const scores = Object.fromEntries(
  Object.entries(lhr.categories).map(([k, v]) => [k, Math.round((v.score ?? 0) * 100)]),
);
const audits = Object.fromEntries(
  [
    'first-contentful-paint',
    'largest-contentful-paint',
    'cumulative-layout-shift',
    'total-blocking-time',
    'interactive',
    'speed-index',
    'total-byte-weight',
  ].map((k) => [k, lhr.audits[k]?.displayValue]),
);
const failed = Object.values(lhr.audits)
  .filter(
    (a) =>
      a.score !== null &&
      a.score < 1 &&
      a.scoreDisplayMode !== 'informative' &&
      a.scoreDisplayMode !== 'manual' &&
      a.scoreDisplayMode !== 'notApplicable',
  )
  .map((a) => `${a.id}: ${a.score}`);
const out = {
  measuredAt: new Date().toISOString(),
  url: `${URL_BASE}/ (the landing page: it needs no sign-in and does not load the database engine)`,
  lighthouseVersion: lhr.lighthouseVersion,
  scores,
  audits,
  notFullScore: failed,
};
writeFileSync(
  new URL('../docs/evidence/lighthouse-mobile.json', import.meta.url).pathname,
  JSON.stringify(out, null, 2),
);
console.log(JSON.stringify(out, null, 2));
await browser.close();
