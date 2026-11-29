// Fails the build if the landing page's JavaScript is over its gzip budget, or its first load is over 300 KB.
// The database engine (SQLite WebAssembly, the server code and the seed) is a separate chunk loaded when a
// screen first needs data, so it is reported separately (docs/DECISIONS.md, ADR 11).
// Usage: node scripts/budget.mjs (after `npm run build`)
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const dir = new URL('../dist/assets', import.meta.url).pathname;
const SHELL_JS_BUDGET = 150 * 1024;
const FIRST_LOAD_BUDGET = 300 * 1024;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
let shell = 0;
let engine = 0;
let css = 0;
let wasm = 0;
for (const f of readdirSync(dir)) {
  if (f.endsWith('.map')) continue;
  const gz = gzipSync(readFileSync(`${dir}/${f}`)).length;
  if (f.endsWith('.js')) {
    if (f.startsWith('runtime-')) engine += gz;
    else shell += gz;
  } else if (f.endsWith('.css')) css += gz;
  else if (f.endsWith('.wasm')) wasm += gz;
}
const html = gzipSync(readFileSync(new URL('../dist/index.html', import.meta.url))).length;
const landing = shell + css + html;
console.log(
  `landing: shell JS ${kb(shell)} gzip (budget ${kb(SHELL_JS_BUDGET)}), CSS ${kb(css)}, HTML ${kb(html)}, first load ${kb(landing)} (budget ${kb(FIRST_LOAD_BUDGET)}); loaded on demand: engine JS ${kb(engine)}, SQLite WebAssembly ${kb(wasm)}`,
);
if (shell > SHELL_JS_BUDGET || landing > FIRST_LOAD_BUDGET) {
  console.error('the landing page is over budget');
  process.exit(1);
}
