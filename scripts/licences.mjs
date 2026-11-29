// Lists the licence of every installed production and development dependency and fails if one is not
// on the allow-list (MIT, Apache-2.0, BSD, ISC and a few other permissive terms). Usage: node scripts/licences.mjs [--markdown]
import { readdirSync, readFileSync, existsSync } from 'node:fs';

const ALLOWED =
  /^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|BlueOak-1\.0\.0|CC0-1\.0|Python-2\.0|MIT-0|Unlicense)$/;
// Weak-copyleft (MPL-2.0, file-level) packages that are used only to test or build and are never part of
// what is shipped. Each exception is listed so it is a decision, not an oversight.
const DEV_ONLY_EXCEPTIONS = new Map([
  ['axe-core', 'MPL-2.0: accessibility test engine, test-only'],
  ['@axe-core/playwright', 'MPL-2.0: accessibility test driver, test-only'],
  ['lightningcss', 'MPL-2.0: CSS tool used by the Vite build, output is our own CSS'],
  [
    'sentry',
    'FSL-1.1-Apache-2.0: pulled in by Lighthouse (a measurement tool); never part of what is shipped',
  ],
]);
const root = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(readFileSync(root, 'utf8'));
const direct = new Set([
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
]);

function* packages(dir) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = `${dir}/${name}`;
    if (name.startsWith('@')) yield* packages(p);
    else if (existsSync(`${p}/package.json`)) yield p;
  }
}

const base = new URL('../node_modules', import.meta.url).pathname;
const rows = [];
for (const p of packages(base)) {
  const j = JSON.parse(readFileSync(`${p}/package.json`, 'utf8'));
  const lic =
    typeof j.license === 'string'
      ? j.license
      : (j.license?.type ?? j.licenses?.map((l) => l.type).join(' OR ') ?? 'UNKNOWN');
  rows.push({ name: j.name, version: j.version, license: lic, direct: direct.has(j.name) });
}
const ok = (l) =>
  l
    .replace(/[()]/g, '')
    .split(/\s+(?:OR|AND)\s+/)
    .some((part) => ALLOWED.test(part.trim()));
const exception = (r) =>
  DEV_ONLY_EXCEPTIONS.has(r.name) ||
  [...DEV_ONLY_EXCEPTIONS.keys()].some((k) => r.name.startsWith(`${k}-`));
const bad = rows.filter((r) => !ok(r.license) && !exception(r));
const byLic = {};
for (const r of rows) byLic[r.license] = (byLic[r.license] ?? 0) + 1;

if (process.argv.includes('--markdown')) {
  console.log('| Package | Version | Licence |');
  console.log('|---|---|---|');
  for (const r of rows.filter((x) => x.direct).sort((a, b) => a.name.localeCompare(b.name)))
    console.log(`| ${r.name} | ${r.version} | ${r.license} |`);
  console.log(
    `\n${rows.length} packages in total (including transitive): ${Object.entries(byLic)
      .sort((a, b) => b[1] - a[1])
      .map(([l, n]) => `${l} ${n}`)
      .join(', ')}.`,
  );
} else {
  console.log(
    `${rows.length} packages; ${Object.entries(byLic)
      .map(([l, n]) => `${l}: ${n}`)
      .join(', ')}`,
  );
}
const excepted = rows.filter((r) => !ok(r.license) && exception(r));
if (excepted.length && !process.argv.includes('--markdown'))
  console.log(
    `dev-only exceptions: ${excepted.map((r) => `${r.name}@${r.version} (${r.license})`).join(', ')}`,
  );
if (bad.length) {
  console.error(
    `not on the allow-list:\n${bad.map((b) => `${b.name}@${b.version} ${b.license}`).join('\n')}`,
  );
  process.exit(1);
}
