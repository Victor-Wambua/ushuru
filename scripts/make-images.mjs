// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG/HTML sources with
// the Chromium that Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const icon = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(html, width, height, out) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  await page.close();
}

for (const size of [192, 512]) {
  await render(
    `<body style="margin:0">${icon.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    size,
    size,
    new URL(`../web/public/icon-${size}.png`, import.meta.url).pathname,
  );
}

const sq = (label, kind) => {
  const styles = {
    paid: 'background:#0b6b52;border:3px solid #0b6b52;color:#fff',
    late: 'border:3px solid #a1252b;color:#a1252b;background:repeating-linear-gradient(135deg,transparent 0 5px,#f8e1e1 5px 10px)',
    due: 'border:6px double #0b6b52;color:#14201a;background:#fafcf8',
    up: 'border:3px dashed #44524a;color:#44524a;background:#fafcf8',
  };
  return `<span style="display:inline-grid;place-items:center;width:46px;height:46px;border-radius:5px;font:700 21px system-ui;${styles[kind]}">${label}</span>`;
};
const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#f2f5f0;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#14201a;position:relative;overflow:hidden">
<div style="position:absolute;left:72px;top:64px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:64px;font-weight:700;letter-spacing:-0.02em">Ushuru <span style="color:#0b6b52"></span></div>
</div>
<div style="position:absolute;left:72px;top:200px;width:660px;font-size:54px;line-height:1.14;font-weight:600">Buy now, pay a little at a time, with every date written down.</div>
<div style="position:absolute;left:72px;top:430px;width:640px;font-family:system-ui,sans-serif;font-size:26px;line-height:1.4;color:#44524a">A deposit, a schedule, grace days, one capped late fee, and an honest view of who is behind. A demo with invented data.</div>
<div style="position:absolute;left:72px;bottom:48px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#44524a">TypeScript · Hono · SQLite in the browser · M-Pesa prompt</div>
<div style="position:absolute;right:72px;top:104px;width:450px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums">
  <div style="font-size:18px;letter-spacing:.06em;text-transform:uppercase;color:#44524a;border-bottom:2px solid #14201a;padding-bottom:8px">Phone, KES 18,600 in all</div>
  <div style="display:flex;gap:10px;margin-top:22px;flex-wrap:wrap">${sq('D', 'paid')}${sq('1', 'paid')}${sq('2', 'paid')}${sq('3', 'late')}${sq('4', 'due')}${sq('5', 'up')}${sq('6', 'up')}</div>
  <table style="width:100%;margin-top:26px;border-collapse:collapse;font-size:21px">
    <tr><td style="padding:7px 0">Deposit today</td><td style="text-align:right">KES 3,600</td></tr>
    <tr><td style="padding:7px 0">6 weekly instalments of</td><td style="text-align:right">KES 2,500</td></tr>
    <tr><td style="padding:7px 0">Plan fee, flat</td><td style="text-align:right">KES 600</td></tr>
    <tr><td style="padding:7px 0;border-top:2px solid #14201a"><b>Late fee, each</b></td><td style="text-align:right;border-top:2px solid #14201a"><b>KES 100, up to 500</b></td></tr>
  </table>
</div>
</body></html>`;
mkdirSync(new URL('../docs', import.meta.url).pathname, { recursive: true });
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
