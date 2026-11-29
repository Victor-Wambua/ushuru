// Fails the build if the application shell's JavaScript is over its gzip budget. The SQLite WebAssembly
// file is reported separately: it is the database engine and is what takes first-load transfer past
// 300 KB (see docs/DECISIONS.md, ADR 9, and docs/ACCEPTANCE.md, row F1).
// Usage: node scripts/budget.mjs (after `npm run build`)
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const dir = new URL('../dist/assets', import.meta.url).pathname;
const SHELL_JS_BUDGET = 150 * 1024;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
let js = 0;
let css = 0;
let wasm = 0;
for (const f of readdirSync(dir)) {
  if (f.endsWith('.map')) continue;
  const gz = gzipSync(readFileSync(`${dir}/${f}`)).length;
  if (f.endsWith('.js')) js += gz;
  else if (f.endsWith('.css')) css += gz;
  else if (f.endsWith('.wasm')) wasm += gz;
}
console.log(
  `shell JS ${kb(js)} gzip (budget ${kb(SHELL_JS_BUDGET)}), CSS ${kb(css)}, SQLite WebAssembly ${kb(wasm)} (separate)`,
);
if (js > SHELL_JS_BUDGET) {
  console.error('shell JavaScript is over budget');
  process.exit(1);
}
