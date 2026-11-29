// Computes WCAG contrast for every text and UI pairing the design uses, in both themes, from the
// tokens in web/src/styles/tokens.css. Exits 1 if a pair is below its threshold.
// Usage: node scripts/contrast.mjs [--markdown]
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles/tokens.css', import.meta.url), 'utf8');

function block(startMarker) {
  const i = css.indexOf(startMarker);
  const open = css.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < css.length; j += 1) {
    if (css[j] === '{') depth += 1;
    if (css[j] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, j);
    }
  }
  throw new Error(`block not found: ${startMarker}`);
}

const vars = (b) =>
  Object.fromEntries(
    [...b.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]),
  );
const light = vars(block(':root {'));
const dark = { ...light, ...vars(block(":root[data-theme='dark']")) };

const lin = (c) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// The focus ring is drawn 2px outside the control (outline-offset), so the colour next to it is the page or
// card behind, not the control's own fill; that is the pair that is checked.
// [foreground, background, minimum ratio, what it is]
const PAIRS = [
  ['ink', 'bg', 4.5, 'Body text on the page'],
  ['ink', 'surface', 4.5, 'Body text on cards and inputs'],
  ['ink', 'surface-2', 4.5, 'Body text on the demo bar and header rows'],
  ['ink-2', 'bg', 4.5, 'Muted text on the page'],
  ['ink-2', 'surface', 4.5, 'Muted text on cards'],
  ['ink-2', 'surface-2', 4.5, 'Muted text on the demo bar'],
  ['accent', 'bg', 4.5, 'Links and quiet buttons on the page'],
  ['accent', 'surface', 4.5, 'Links on cards'],
  ['accent', 'surface-2', 4.5, 'Links on the demo bar'],
  ['accent-hover', 'bg', 4.5, 'Link hover on the page'],
  ['on-accent', 'accent', 4.5, 'Text on the primary button'],
  ['on-accent', 'accent-hover', 4.5, 'Text on the primary button, hover'],
  ['ok', 'bg', 4.5, 'Success status text'],
  ['ok', 'ok-bg', 4.5, 'Success notice text'],
  ['ink', 'ok-bg', 4.5, 'Body text in a success notice'],
  ['warn', 'bg', 4.5, 'Warning status text'],
  ['ink', 'warn-bg', 4.5, 'Body text in a warning notice'],
  ['bad', 'bg', 4.5, 'Error text on the page'],
  ['bad', 'surface', 4.5, 'Error text on cards'],
  ['bad', 'bad-bg', 4.5, 'Error text in an error notice'],
  ['ink', 'bad-bg', 4.5, 'Body text in an error notice'],
  ['info', 'bg', 4.5, 'Info status text'],
  ['ink', 'info-bg', 4.5, 'Body text in an info notice'],
  ['focus', 'bg', 3, 'Focus ring on the page'],
  ['focus', 'surface', 3, 'Focus ring on cards'],
  ['rule-strong', 'bg', 3, 'Input and button borders on the page'],
  ['rule-strong', 'surface', 3, 'Input and button borders on cards'],
  ['accent', 'surface', 3, 'Accent as a UI indicator (active tab, nav marker)'],
  ['ok', 'surface', 4.5, 'Paid state text on a stall row'],
  ['info', 'surface', 4.5, 'Waiting state text on a stall row'],
  ['warn', 'surface', 4.5, 'Held and warning text on cards'],
  ['ink-2', 'surface', 7, 'Collector round: muted text in direct sunlight (AAA)'],
  ['ink', 'surface', 7, 'Collector round: stall numbers in direct sunlight (AAA)'],
];

const rows = [];
let failed = 0;
for (const [fg, bg, min, what] of PAIRS) {
  const cells = [light, dark].map((t) => {
    const r = ratio(t[fg], t[bg]);
    const ok = r >= min;
    if (!ok) failed += 1;
    return { r, ok };
  });
  rows.push({ fg, bg, min, what, light: cells[0], dark: cells[1] });
}

if (process.argv.includes('--markdown')) {
  console.log('| Pair | Used for | Needs | Light | Dark |');
  console.log('|---|---|---|---|---|');
  for (const r of rows) {
    console.log(
      `| \`${r.fg}\` on \`${r.bg}\` | ${r.what} | ${r.min}:1 | ${r.light.r.toFixed(2)}:1 | ${r.dark.r.toFixed(2)}:1 |`,
    );
  }
} else {
  for (const r of rows) {
    console.log(
      `${r.light.ok && r.dark.ok ? 'ok  ' : 'FAIL'} ${r.fg.padEnd(13)} on ${r.bg.padEnd(10)} need ${String(r.min).padEnd(3)} light ${r.light.r.toFixed(2)} dark ${r.dark.r.toFixed(2)}  ${r.what}`,
    );
  }
}
console.log(`\n${rows.length} pairs checked in two themes, ${failed} below threshold`);
process.exit(failed === 0 ? 0 : 1);
