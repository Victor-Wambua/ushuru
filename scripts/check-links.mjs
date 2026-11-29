// Checks the links the project promises: every relative link in the Markdown files resolves to a file
// in the repository, and (with --online) the live demo, the source, the case study and the standards
// answer HTTP 200. Usage: node scripts/check-links.mjs [--online]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const problems = [];
let checked = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = target.split('#')[0];
    if (!path) continue;
    checked += 1;
    if (!existsSync(resolve(dirname(f), path)))
      problems.push(`${f}: broken relative link ${target}`);
  }
}
console.log(`${checked} relative links checked in ${files.length} Markdown files`);

if (process.argv.includes('--online')) {
  const URLS = [
    'https://victor-wambua.github.io/ushuru/',
    'https://github.com/Victor-Wambua/ushuru',
    'https://github.com/Victor-Wambua/ushuru/blob/main/docs/CASE-STUDY.md',
    'https://github.com/Victor-Wambua/ushuru/blob/main/docs/DECISIONS.md',
    'https://github.com/Victor-Wambua/engineering-standards/blob/main/QUALITY-BAR.md',
    'https://github.com/Victor-Wambua/mpesa-gateway',
  ];
  for (const u of URLS) {
    let status = 0;
    for (let attempt = 0; attempt < 5 && status !== 200; attempt += 1) {
      try {
        status = (await fetch(u, { redirect: 'follow' })).status;
      } catch {
        status = 0;
      }
      if (status !== 200) await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    }
    console.log(`${status} ${u}`);
    if (status !== 200) problems.push(`${u} answered ${status}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
