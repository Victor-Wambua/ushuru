import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { all, get, run, scalar } from '../server/db/core.ts';
import {
  creditBalance,
  planCharge,
  quoteOptions,
  recordFee,
  type RecordInput,
} from '../server/domain/charge.ts';
import { getMarket, getStall } from '../server/domain/register.ts';
import {
  addCalendarDay,
  addExemption,
  addSchedule,
  addWaiver,
  setStallStatus,
} from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

const cash = (w: World, stall: string, extra: Partial<RecordInput> = {}): RecordInput => ({
  stallId: w.stalls[stall] as number,
  kind: 'day',
  channel: 'cash',
  sourceRef: ref('cash'),
  mode: 'live',
  collectorId: w.users.c1,
  ...extra,
});

const rejects = (fn: () => unknown, code: string) => {
  assert.throws(fn, (e: unknown) => e instanceof HttpError && e.code === code, code);
};

test('cash: a fee is recorded with a numbered receipt, the days it covers, a balanced journal entry and an audit row', async () => {
  const w = await makeWorld();
  const r = recordFee(w.collector, cash(w, 'A1'));
  assert.equal(r.outcome, 'recorded');
  if (r.outcome !== 'recorded') return;
  assert.equal(r.amountKes, 50, 'the amount is the schedule, not the caller');
  assert.equal(r.receiptNo, 'SKU-000001');
  assert.match(r.code, /^SKU-000001-[0-9A-Z]{8}$/);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage WHERE released_at IS NULL', [], 0), 1);
  const lines = all<{ account: string; side: string; amount_kes: number }>(
    w.db,
    'SELECT account, side, amount_kes FROM journal_lines ORDER BY id',
  ).map((l) => ({ ...l }));
  assert.deepEqual(lines, [
    { account: '1100', side: 'D', amount_kes: 50 },
    { account: '4100', side: 'C', amount_kes: 50 },
  ]);
  assert.equal(
    get<{ action: string }>(w.db, "SELECT action FROM audit_log WHERE action = 'fee.recorded'")
      ?.action,
    'fee.recorded',
  );
});

test('the amount cannot be chosen by the collector: a cash entry ignores any amount it is given', async () => {
  const w = await makeWorld();
  const r = recordFee(w.collector, { ...cash(w, 'A3'), amountKes: 1 });
  assert.equal(r.outcome === 'recorded' && r.amountKes, 100);
});

test('one fee per stall per day: a second payment is refused before anything is written', async () => {
  const w = await makeWorld();
  recordFee(w.collector, cash(w, 'A1'));
  const before = scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0);
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'already_paid');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), before);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 1);
});

test('a double tap: the same source reference records once and returns the same receipt', async () => {
  const w = await makeWorld();
  const input = cash(w, 'A1');
  const a = recordFee(w.collector, input);
  const b = recordFee(w.collector, input);
  assert.equal(a.outcome, 'recorded');
  assert.equal(b.outcome, 'recorded');
  if (a.outcome === 'recorded' && b.outcome === 'recorded') {
    assert.equal(b.idempotent, true);
    assert.equal(b.receiptNo, a.receiptNo);
    assert.equal(b.code, a.code);
  }
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
});

test('the same M-Pesa receipt arriving under another reference is the same payment', async () => {
  const w = await makeWorld();
  const a = recordFee(w.collector, {
    ...cash(w, 'A1'),
    channel: 'prompt',
    mode: 'taken',
    amountKes: 50,
    mpesaReceipt: 'QWE123ABCD',
  });
  const b = recordFee(w.collector, {
    ...cash(w, 'A1'),
    channel: 'prompt',
    mode: 'taken',
    amountKes: 50,
    mpesaReceipt: 'QWE123ABCD',
  });
  assert.equal(a.outcome, 'recorded');
  assert.equal(b.outcome === 'recorded' && b.idempotent, true);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 1);
});

test('money already taken for a stall that is already paid is held for an officer, never double counted', async () => {
  const w = await makeWorld();
  recordFee(w.collector, {
    ...cash(w, 'A1'),
    channel: 'prompt',
    mode: 'taken',
    amountKes: 50,
    mpesaReceipt: 'AAA111',
  });
  const second = cash(w, 'A1', { mode: 'taken' });
  const r = recordFee(w.collector, second);
  assert.equal(r.outcome, 'held');
  if (r.outcome !== 'held') return;
  assert.equal(r.reason, 'already_paid');
  assert.equal(recordFee(w.collector, second).outcome, 'held', 'repeating it holds nothing more');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM exceptions', [], 0), 1);
  assert.equal(
    scalar(w.db, "SELECT SUM(amount_kes) FROM journal_lines WHERE account = '4100'", [], 0),
    50,
    'revenue counts one fee',
  );
  assert.equal(
    scalar(
      w.db,
      "SELECT SUM(amount_kes) FROM journal_lines WHERE account = '2100' AND side = 'C'",
      [],
      0,
    ),
    50,
  );
});

test('a weekly pass covers every market day from today to Saturday, and nothing else can be taken for those days', async () => {
  const w = await makeWorld();
  const r = recordFee(w.collector, cash(w, 'A1', { kind: 'week' }));
  assert.equal(r.outcome === 'recorded' && r.amountKes, 250);
  const days = all<{ date: string }>(w.db, 'SELECT date FROM coverage ORDER BY date').map(
    (d) => d.date,
  );
  assert.deepEqual(days, [
    '2026-03-02',
    '2026-03-03',
    '2026-03-04',
    '2026-03-05',
    '2026-03-06',
    '2026-03-07',
  ]);
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'already_paid');
  w.clock.set('2026-03-04');
  rejects(() => recordFee(w.collector, cash(w, 'A1', { kind: 'week' })), 'already_paid');
  w.clock.set('2026-03-09');
  assert.equal(
    recordFee(w.collector, cash(w, 'A1')).outcome,
    'recorded',
    'the next Monday is free again',
  );
});

test('a pass bought mid-week covers only the days left, at the full price', async () => {
  const w = await makeWorld();
  w.clock.set('2026-03-05');
  const r = recordFee(w.collector, cash(w, 'A3', { kind: 'week' }));
  assert.equal(r.outcome === 'recorded' && r.amountKes, 500);
  assert.equal(
    scalar(w.db, 'SELECT COUNT(*) FROM coverage', [], 0),
    3,
    'Thursday, Friday, Saturday',
  );
});

test('a pass that would cover one market day is refused in favour of the daily fee', async () => {
  const w = await makeWorld();
  w.clock.set('2026-03-07');
  rejects(() => recordFee(w.collector, cash(w, 'A1', { kind: 'week' })), 'pass_too_short');
});

test('refusals: closed market day, inactive stall, exempt stall and waived day', async () => {
  const w = await makeWorld();
  w.clock.set('2026-03-08');
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'not_market_day');
  w.clock.set('2026-03-02');
  addCalendarDay(w.officer, {
    marketId: w.marketId,
    date: '2026-03-03',
    kind: 'holiday',
    note: 'Public holiday',
  });
  w.clock.set('2026-03-03');
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'not_market_day');
  w.clock.set('2026-03-04');
  setStallStatus(w.supervisor, w.stalls['A2'] as number, 'inactive', 'Trader has left');
  rejects(() => recordFee(w.collector, cash(w, 'A2')), 'stall_inactive');
  addExemption(w.officer, {
    stallId: w.stalls['A3'] as number,
    fromDate: '2026-03-04',
    toDate: '2026-03-05',
    reason: 'Cleared by the officer',
  });
  rejects(() => recordFee(w.collector, cash(w, 'A3')), 'stall_exempt');
  addWaiver(w.officer, {
    marketId: w.marketId,
    sectionId: null,
    date: '2026-03-04',
    reason: 'Closed by rain',
  });
  rejects(() => recordFee(w.collector, cash(w, 'A4')), 'market_waived');
});

test('a fee schedule change cannot take effect today, so one day never has two fees', async () => {
  const w = await makeWorld();
  const change = (from: string) =>
    addSchedule(w.officer, {
      marketId: w.marketId,
      stallType: 'mat',
      effectiveFrom: from,
      dailyKes: 80,
      weeklyKes: 400,
      monthlyKes: 1400,
    });
  rejects(() => change('2026-03-02'), 'effective_in_past');
  rejects(() => change('2026-02-20'), 'effective_in_past');
  change('2026-03-03');
  assert.equal(recordFee(w.collector, cash(w, 'A1')).outcome, 'recorded');
  assert.equal(
    scalar(w.db, 'SELECT amount_kes FROM payments', [], 0),
    50,
    'today is still charged at the old fee',
  );
  w.clock.set('2026-03-03');
  const r = recordFee(w.collector, cash(w, 'A1'));
  assert.equal(r.outcome === 'recorded' && r.amountKes, 80, 'tomorrow at the new fee');
});

test('a closed day takes no new fee: live is refused, money already taken is held', async () => {
  const w = await makeWorld();
  run(
    w.db,
    `INSERT INTO periods (market_id, kind, key, closed_at, closed_by, snapshot) VALUES (?,?,?,?,?,?)`,
    w.marketId,
    'day',
    '2026-03-02',
    w.clock.now(),
    null,
    '{}',
  );
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'day_closed');
  const r = recordFee(w.collector, cash(w, 'A1', { mode: 'taken' }));
  assert.equal(r.outcome, 'held');
  assert.equal(r.outcome === 'held' && r.reason, 'day_closed');
  assert.equal(
    get<{ kind: string }>(w.db, 'SELECT kind FROM exceptions')?.kind,
    'late_after_close',
  );
});

test('cash for a stall with a prompt in flight is refused until the prompt is cancelled', async () => {
  const w = await makeWorld();
  run(
    w.db,
    `INSERT INTO payment_requests (id, market_id, stall_id, kind, biz_date, amount_kes, provider, idem_key, status, created_at, updated_at, expires_at)
     VALUES ('SKU-A1-0302', ?, ?, 'day', '2026-03-02', 50, 'simulator', 'k1', 'pending', 1, 1, 2)`,
    w.marketId,
    w.stalls['A1'] as number,
  );
  rejects(() => recordFee(w.collector, cash(w, 'A1')), 'request_in_flight');
});

test('receipt numbers are gapless per market, and the database itself refuses a skipped number', async () => {
  const w = await makeWorld();
  for (const s of ['A1', 'A2', 'A3', 'A4']) recordFee(w.collector, cash(w, s));
  assert.deepEqual(
    all<{ no: number }>(w.db, "SELECT no FROM receipts WHERE series = 'SKU' ORDER BY no").map(
      (r) => r.no,
    ),
    [1, 2, 3, 4],
  );
  const d1 = recordFee(w.as(w.actors.c3), {
    stallId: w.stalls['D1'] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c3,
  });
  assert.equal(
    d1.outcome === 'recorded' && d1.receiptNo,
    'DRB-000001',
    'each market has its own series',
  );
  assert.throws(
    () =>
      run(
        w.db,
        `INSERT INTO receipts (series, no, payment_id, market_id, stall_id, kind, start_date, end_date, amount_kes, mac, is_test, issued_at) VALUES ('SKU', 9, 1, ?, ?, 'day', '2026-03-02', '2026-03-02', 50, '00000000', 0, 1)`,
        w.marketId,
        w.stalls['A1'] as number,
      ),
    /gapless/,
  );
});

test('the money tables are append-only: no UPDATE or DELETE on payments, receipts, journal, banking or audit', async () => {
  const w = await makeWorld();
  recordFee(w.collector, cash(w, 'A1'));
  for (const table of [
    'payments',
    'receipts',
    'journal_entries',
    'journal_lines',
    'audit_log',
    'fee_schedules',
    'stall_status_log',
  ])
    for (const sql of [`UPDATE ${table} SET id = id`, `DELETE FROM ${table}`])
      assert.throws(() => run(w.db, sql), /append-only/, `${sql}`);
  assert.throws(() => run(w.db, 'DELETE FROM coverage'), /never deleted/);
  assert.throws(() => run(w.db, 'UPDATE coverage SET date = date'), /only be released/);
});

test('a sandbox test payment gets a receipt in its own series, covers nothing and touches no revenue', async () => {
  const w = await makeWorld();
  const t = recordFee(w.collector, {
    ...cash(w, 'A1'),
    channel: 'prompt',
    mode: 'taken',
    amountKes: 1,
    isTest: true,
    mpesaReceipt: 'SBX0001',
  });
  assert.equal(t.outcome === 'recorded' && t.receiptNo, 'T-SKU-000001');
  assert.equal(t.outcome === 'recorded' && t.isTest, true);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage', [], 0), 0);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), 0);
  assert.equal(
    recordFee(w.collector, cash(w, 'A1')).outcome,
    'recorded',
    'the stall can still pay its real fee',
  );
});

test('credit pays a fee only when the stall has enough, and uses it up', async () => {
  const w = await makeWorld();
  const stall = w.stalls['A1'] as number;
  rejects(
    () =>
      recordFee(w.collector, {
        stallId: stall,
        kind: 'day',
        channel: 'credit',
        sourceRef: ref(),
        mode: 'live',
      }),
    'no_credit',
  );
  run(
    w.db,
    `INSERT INTO credits (stall_id, amount_kes, kind, ref, at) VALUES (?,?,?,?,?)`,
    stall,
    50,
    'add',
    'test',
    1,
  );
  const r = recordFee(w.collector, {
    stallId: stall,
    kind: 'day',
    channel: 'credit',
    sourceRef: ref(),
    mode: 'live',
  });
  assert.equal(r.outcome, 'recorded');
  assert.equal(creditBalance(w.db, stall), 0);
  assert.throws(
    () =>
      run(
        w.db,
        `INSERT INTO credits (stall_id, amount_kes, kind, ref, at) VALUES (?,?,?,?,?)`,
        stall,
        -1,
        'use',
        'x',
        1,
      ),
    /below zero/,
  );
});

test('the quote lists each way to pay, what it covers and why one is unavailable', async () => {
  const w = await makeWorld();
  const market = getMarket(w.db, w.marketId);
  const stall = getStall(w.db, w.stalls['A3'] as number);
  const q = quoteOptions(w.db, market, stall, '2026-03-02');
  assert.deepEqual(
    q.map((o) => [o.kind, o.amountKes, o.marketDays, o.available]),
    [
      ['day', 100, 1, true],
      ['week', 500, 6, true],
      ['month', 1800, 26, true],
    ],
  );
  recordFee(w.collector, cash(w, 'A3'));
  const after = quoteOptions(w.db, market, stall, '2026-03-02');
  assert.ok(after.every((o) => !o.available));
  assert.match(after[0]?.reason ?? '', /already paid for 2 Mar 2026 \(receipt SKU-000001\)/);
  assert.equal(
    planCharge(w.db, market, stall, 'day', '2026-03-03').block,
    null,
    'tomorrow is open',
  );
});

test('property: whatever sequence of charges is tried, a stall is never covered twice for one day, and each success covers exactly its window', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          stall: fc.constantFrom('A1', 'A2', 'A3'),
          kind: fc.constantFrom('day', 'week', 'month' as const),
          day: fc.integer({ min: 0, max: 20 }),
          mode: fc.constantFrom('live', 'taken' as const),
        }),
        { minLength: 1, maxLength: 25 },
      ),
      async (ops) => {
        const w = await makeWorld();
        let recorded = 0;
        let covered = 0;
        for (const op of ops) {
          const d = new Date(Date.UTC(2026, 2, 2 + op.day)).toISOString().slice(0, 10);
          w.clock.set(d);
          const input = cash(w, op.stall, { kind: op.kind, mode: op.mode });
          try {
            const before = scalar<number>(w.db, 'SELECT COUNT(*) FROM coverage', [], 0);
            const r = recordFee(w.collector, input);
            if (r.outcome === 'recorded') {
              recorded += 1;
              covered += scalar<number>(w.db, 'SELECT COUNT(*) FROM coverage', [], 0) - before;
            }
          } catch (e) {
            assert.ok(e instanceof HttpError);
          }
        }
        const dup = scalar<number>(
          w.db,
          `SELECT COUNT(*) FROM (SELECT stall_id, date FROM coverage WHERE released_at IS NULL GROUP BY stall_id, date HAVING COUNT(*) > 1)`,
          [],
          0,
        );
        assert.equal(dup, 0);
        assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), recorded);
        assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage', [], 0), covered);
        const rev = scalar<number>(
          w.db,
          "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account='4100' AND side='C'",
          [],
          0,
        );
        assert.equal(
          rev,
          scalar<number>(w.db, 'SELECT COALESCE(SUM(amount_kes),0) FROM payments', [], 0),
          'revenue equals payments recorded',
        );
      },
    ),
    { numRuns: 25 },
  );
});
