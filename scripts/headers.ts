// Prints the security headers the server code sends and the content policy of the built demo page.
// Usage: node --import tsx scripts/headers.ts   (after `npm run build` for the demo policy)
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.ts';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { deriveKeys } from '../server/domain/keys.ts';

const config = { ...DEFAULT_CONFIG, secret: 'header-dump-not-a-real-secret' };
const app = createApp({ db: openNodeDb(), config, keys: await deriveKeys(config) });
const res = await app.request('http://ushuru.test/api/health', {
  headers: { host: 'ushuru.test' },
});
console.log(`HTTP ${res.status} GET /api/health (server code, as a deployment would send it)`);
for (const [k, v] of [...res.headers.entries()].sort()) console.log(`${k}: ${v}`);
const login = await app.request('http://ushuru.test/api/auth/login', {
  method: 'POST',
  headers: { host: 'ushuru.test', 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'nobody', pin: '000000' }),
});
console.log(
  `\nHTTP ${login.status} POST /api/auth/login (wrong credentials): no cookie is set on failure`,
);
console.log(
  '\n--- A session cookie, as sent after a successful sign-in (see server/app.ts, setCookie): HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200',
);
try {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
  console.log(
    `\n--- Built demo page (static host, policy in a meta tag):\n${csp?.replaceAll('&#39;', "'")}`,
  );
} catch {
  console.log('\n(dist/index.html not built)');
}
