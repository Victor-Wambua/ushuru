// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG/HTML sources with
// the Chromium that Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { encode } from 'uqr';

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

// A real QR code (the same encoder the app uses) for a sample code that is not a real receipt.
const qr = encode('SKU-000412-7QH4K9XD', { ecc: 'M', border: 1 }).data;
const qrSvg = `<svg width="120" height="120" viewBox="0 0 ${qr.length} ${qr.length}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#fff"/>${qr
  .map((row, y) =>
    row.map((on, x) => (on ? `<rect x="${x}" y="${y}" width="1" height="1"/>` : '')).join(''),
  )
  .join('')}</svg>`;

const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#f6f2e9;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#1a1814;position:relative;overflow:hidden">
<div style="position:absolute;left:72px;top:64px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:64px;font-weight:700;letter-spacing:-0.02em">Ush<span style="color:#17407f">uru</span></div>
</div>
<div style="position:absolute;left:72px;top:200px;width:640px;font-size:54px;line-height:1.14;font-weight:600">A stall fee paid by M&#8209;Pesa, and a receipt anyone can check.</div>
<div style="position:absolute;left:72px;top:440px;width:620px;font-family:system-ui,sans-serif;font-size:26px;line-height:1.4;color:#4a443a">One fee per stall per day. Cash listed until it is banked. Expected against collected, per market. A demo with invented data.</div>
<div style="position:absolute;left:72px;bottom:48px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#4a443a">TypeScript · Hono · SQLite in the browser · M&#8209;Pesa prompt</div>
<div style="position:absolute;right:72px;top:84px;width:420px;background:#fffdf8;border:3px solid #1a1814;padding:24px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums">
  <div style="display:flex;justify-content:space-between;border-bottom:3px solid #1a1814;padding-bottom:10px"><b style="font:700 28px 'Iowan Old Style',Georgia,serif">Soko Kuu</b><span style="border:3px solid #17407f;color:#17407f;padding:2px 10px;font-weight:700;transform:rotate(-2deg)">DAILY FEE</span></div>
  <table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:21px">
    <tr><td style="padding:6px 0;color:#4a443a">Receipt</td><td style="text-align:right">SKU-000412</td></tr>
    <tr><td style="padding:6px 0;color:#4a443a">Stall</td><td style="text-align:right">A12, Vegetables</td></tr>
    <tr><td style="padding:6px 0;color:#4a443a">Covers</td><td style="text-align:right">28 Nov 2026</td></tr>
    <tr><td style="padding:6px 0;border-top:2px solid #1a1814"><b>Amount</b></td><td style="text-align:right;border-top:2px solid #1a1814"><b>KES 60</b></td></tr>
  </table>
  <div style="display:flex;align-items:center;gap:18px;margin-top:18px">${qrSvg}<div style="font:700 20px ui-monospace,Menlo,monospace;letter-spacing:.02em">SKU-000412<br>-7QH4K9XD</div></div>
</div>
</body></html>`;
mkdirSync(new URL('../docs', import.meta.url).pathname, { recursive: true });
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
