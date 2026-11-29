// A small, dependency-free secret scan for CI and for a local pre-push check. It looks for the shapes
// of real credentials in tracked files and fails if it finds one. The gateway's PUBLISHABLE demo key
// (pk_sandbox_duka_demo_...) is public by design and is allowed; secret keys, tokens, private keys and
// cloud credentials are not. Usage: node scripts/secret-scan.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const RULES = [
  ['private key block', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Stripe secret key', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ['gateway secret key', /\bsk_(?:sandbox|live)_[A-Za-z0-9_]{8,}\b/],
  ['generic bearer token in code', /Bearer\s+(?!\$\{|<|pk_|\*)[A-Za-z0-9_\-.=]{32,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  [
    'password assignment',
    /\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*['"][^'"\s]{12,}['"]/i,
  ],
];

// Lines that are allowed to look like a secret: the public demo key and documented fake values.
const ALLOW = [
  /pk_sandbox_duka_demo_[0-9a-f]+/,
  /\bfake\b|\bexample\b|\bsynthetic\b|\bplaceholder\b/i,
];

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
  .filter(
    (f) =>
      !/\.(png|jpe?g|wasm|ico|map|lock)$/.test(f) &&
      f !== 'package-lock.json' &&
      f !== 'scripts/secret-scan.mjs',
  );

const hits = [];
for (const f of files) {
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.length > 2000) return;
    for (const [name, re] of RULES) {
      if (re.test(line) && !ALLOW.some((a) => a.test(line))) hits.push(`${f}:${i + 1}: ${name}`);
    }
  });
}

if (hits.length) {
  console.error(`secret scan: ${hits.length} possible secret(s)\n${hits.join('\n')}`);
  process.exit(1);
}
console.log(`secret scan: ${files.length} tracked files checked, nothing found`);
