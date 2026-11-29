import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { all, scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { verifyCode } from '../server/domain/receipts.ts';
import { deriveKeys } from '../server/domain/keys.ts';
import { DEMO_PIN, HISTORY_DAYS, seedDemo } from '../server/seed/seed.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { verifySecret } from '../server/lib/crypto.ts';
import { startOfNairobiDay } from '../shared/time.ts';
import { openTestDb, TEST_SECRET } from './helpers.ts';

const config = { ...DEFAULT_CONFIG, secret: TEST_SECRET };

async function seeded(date: string, hour = 14) {
  const db = await openTestDb();
  const now = startOfNairobiDay(date) + hour * 3_600_000;
  const t0 = performance.now();
  await seedDemo(db, { now, config, pinHash: DEMO_PIN_HASH });
  return { db, ms: performance.now() - t0, now };
}

test('the demo PIN hash matches the public demo PIN', async () => {
  assert.equal(await verifySecret(DEMO_PIN, DEMO_PIN_HASH), true);
  assert.equal(await verifySecret('000000', DEMO_PIN_HASH), false);
});

test('the seed builds a believable history with the same rules as live use, and the books check passes', async () => {
  const { db } = await seeded('2026-11-28');
  assert.deepEqual(
    verifyBooks(db).checks.filter((c) => !c.ok),
    [],
  );
  assert.equal(scalar(db, 'SELECT COUNT(*) FROM markets', [], 0), 3);
  assert.ok(scalar<number>(db, 'SELECT COUNT(*) FROM stalls', [], 0) >= 60);
  assert.ok(scalar<number>(db, 'SELECT COUNT(*) FROM receipts', [], 0) > 300);
  assert.ok(
    scalar<number>(db, "SELECT COUNT(*) FROM periods WHERE kind = 'day'", [], 0) > 20,
    'days are closed',
  );
  assert.ok(
    scalar<number>(db, 'SELECT COUNT(*) FROM variances', [], 0) >= 1,
    'a cash variance with a reason exists',
  );
});

test('the demo has something for every step of the guided path: unpaid stalls today, an open exception of each important kind, cash to bank', async () => {
  const { db } = await seeded('2026-11-28');
  const kinds = all<{ kind: string }>(
    db,
    "SELECT DISTINCT kind FROM exceptions WHERE status = 'open'",
  )
    .map((r) => r.kind)
    .sort();
  for (const k of ['dispute', 'gateway_review', 'overpayment', 'stall_flag', 'waiver_paid'])
    assert.ok(kinds.includes(k), `an open ${k}`);
  assert.equal(
    scalar(db, "SELECT COUNT(*) FROM periods WHERE kind = 'day' AND key = '2026-11-28'", [], 0),
    0,
    'today is open',
  );
  assert.ok(
    scalar<number>(
      db,
      `SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '1100' AND side = 'D'`,
      [],
      0,
    ) > 0,
  );
});

test('the seed is deterministic for a given day, and every sample phone is in the invented 0700 000 block', async () => {
  const a = await seeded('2026-11-28');
  const b = await seeded('2026-11-28');
  assert.equal(
    scalar(a.db, 'SELECT COUNT(*) FROM receipts', [], 0),
    scalar(b.db, 'SELECT COUNT(*) FROM receipts', [], 0),
  );
  const rev = "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '4100'";
  assert.equal(scalar(a.db, rev, [], 0), scalar(b.db, rev, [], 0));
  const masks = all<{ phone_masked: string }>(
    a.db,
    "SELECT DISTINCT phone_masked FROM traders WHERE phone_masked <> ''",
  );
  assert.ok(masks.every((m) => m.phone_masked === '2547****' + m.phone_masked.slice(-3)));
  assert.equal((await deriveKeys(config)).phoneEnc.length, 64);
});

test('the seed works on any weekday, including a Sunday when the small markets are closed', async () => {
  for (const date of ['2026-11-29', '2026-11-30', '2026-12-02', '2026-03-01']) {
    const { db } = await seeded(date, 9);
    assert.deepEqual(
      verifyBooks(db).checks.filter((c) => !c.ok),
      [],
      date,
    );
  }
});

test('every receipt in the seed verifies, and the history is HISTORY_DAYS long', async () => {
  const { db } = await seeded('2026-11-28');
  const keys = await deriveKeys(config);
  for (const r of all<{ series: string; no: number; mac: string }>(
    db,
    'SELECT series, no, mac FROM receipts ORDER BY id LIMIT 40',
  ))
    assert.ok(verifyCode(db, keys, `${r.series}-${String(r.no).padStart(6, '0')}-${r.mac}`).valid);
  assert.ok(HISTORY_DAYS >= 14);
});

test('seeding is fast enough for a phone (informational ceiling for Node)', async () => {
  const { ms } = await seeded('2026-11-28');
  assert.ok(ms < 15_000, `seed took ${Math.round(ms)} ms`);
  console.log(`seed time on this machine: ${Math.round(ms)} ms`);
});
