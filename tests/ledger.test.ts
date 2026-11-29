import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { all, scalar } from '../server/db/core.ts';
import { cashAwaiting, listBanking, recordBanking } from '../server/domain/banking.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { recordFee } from '../server/domain/charge.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

const cash = (w: World, stall: string) =>
  recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c1,
  });
const bank = (w: World, banked: number, slip: string, reason = '', date = '2026-03-02') =>
  recordBanking(w.supervisor, {
    marketId: w.marketId,
    collectorId: w.users.c1,
    forDate: date,
    bankedKes: banked,
    slipRef: slip,
    reason,
  });
const rejects = (fn: () => unknown, code: string) => {
  assert.throws(fn, (e: unknown) => e instanceof HttpError && e.code === code, code);
};
const books = (w: World) => {
  const b = verifyBooks(w.db);
  assert.deepEqual(
    b.checks.filter((c) => !c.ok),
    [],
    'every book check passes',
  );
};

test('cash is listed against the collector and the day until it is banked', async () => {
  const w = await makeWorld();
  for (const s of ['A1', 'A2', 'A3']) cash(w, s);
  const a = cashAwaiting(w.db, w.marketId);
  assert.equal(a.totalKes, 200);
  assert.equal(a.oldestDate, '2026-03-02');
  assert.deepEqual(
    a.rows.map((r) => [r.collectorName, r.forDate, r.outstandingKes]),
    [['collector1', '2026-03-02', 200]],
  );
  books(w);
});

test('banking the exact amount clears the cash with no variance, and the books balance', async () => {
  const w = await makeWorld();
  for (const s of ['A1', 'A2', 'A3']) cash(w, s);
  const row = bank(w, 200, 'SLIP-001');
  assert.equal(row.varianceKes, 0);
  assert.equal(cashAwaiting(w.db, w.marketId).totalKes, 0);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM variances', [], 0), 0);
  books(w);
});

test('a shortage is banked with a variance and a reason, never edited away: banked plus variance equals collected', async () => {
  const w = await makeWorld();
  for (const s of ['A1', 'A2', 'A3']) cash(w, s);
  rejects(() => bank(w, 180, 'SLIP-002'), 'reason_required');
  assert.equal(
    scalar(w.db, 'SELECT COUNT(*) FROM cash_banking', [], 0),
    0,
    'nothing was written by the refused attempt',
  );
  const row = bank(w, 180, 'SLIP-002', 'Change given to a trader out of the float');
  assert.equal(row.expectedKes, 200);
  assert.equal(row.bankedKes + row.varianceKes, 200);
  const v = all<{ kind: string; amount_kes: number; reason: string }>(
    w.db,
    'SELECT kind, amount_kes, reason FROM variances',
  ).map((r) => ({ ...r }));
  assert.deepEqual(v, [
    { kind: 'shortage', amount_kes: 20, reason: 'Change given to a trader out of the float' },
  ]);
  assert.equal(
    scalar(
      w.db,
      "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '5200' AND side = 'D'",
      [],
      0,
    ),
    20,
  );
  assert.throws(() => all(w.db, 'DELETE FROM variances'), /append-only/);
  books(w);
});

test('an overage is a variance too', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  const row = bank(w, 60, 'SLIP-003', 'A trader paid KES 10 extra');
  assert.equal(row.varianceKes, -10);
  assert.equal(all<{ kind: string }>(w.db, 'SELECT kind FROM variances')[0]?.kind, 'overage');
  books(w);
});

test('banking nothing at all is a shortage of the whole amount, and needs a reason', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  rejects(() => bank(w, 0, 'SLIP-004'), 'reason_required');
  const row = bank(w, 0, 'SLIP-004', 'Cash not handed over');
  assert.equal(row.varianceKes, 50);
  books(w);
});

test('the same cash cannot be banked twice, a slip reference cannot be reused, and later cash is banked separately', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  bank(w, 50, 'SLIP-005');
  rejects(() => bank(w, 50, 'SLIP-006'), 'nothing_to_bank');
  cash(w, 'A2');
  rejects(() => bank(w, 50, 'SLIP-005'), 'duplicate_slip');
  bank(w, 50, 'SLIP-007');
  assert.equal(listBanking(w.db, w.marketId).length, 2);
  books(w);
});

test('banking validates its inputs: whole shillings, a real slip reference, not a future day', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  rejects(() => bank(w, 12.5, 'SLIP-008'), 'unprocessable');
  rejects(() => bank(w, -1, 'SLIP-008'), 'unprocessable');
  rejects(() => bank(w, 50, 'x'), 'unprocessable');
  rejects(() => bank(w, 50, 'SLIP 008'), 'unprocessable');
  rejects(() => bank(w, 50, 'SLIP-008', '', '2026-03-03'), 'unprocessable');
});

test('banking is limited to the market the supervisor is assigned to', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  const other = w.as({ ...w.actors.sup, marketIds: [w.market2Id] });
  rejects(
    () =>
      recordBanking(other, {
        marketId: w.marketId,
        collectorId: w.users.c1,
        forDate: '2026-03-02',
        bankedKes: 50,
        slipRef: 'SLIP-009',
        reason: '',
      }),
    'forbidden',
  );
});

test('property: any mix of cash, holds and banking keeps every book check true', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          fc.record({
            op: fc.constant('cash' as const),
            stall: fc.constantFrom('A1', 'A2', 'A3', 'A4', 'B1', 'B2'),
            day: fc.integer({ min: 0, max: 3 }),
            mode: fc.constantFrom('live', 'taken' as const),
          }),
          fc.record({
            op: fc.constant('bank' as const),
            day: fc.integer({ min: 0, max: 3 }),
            short: fc.integer({ min: -20, max: 60 }),
          }),
        ),
        { minLength: 1, maxLength: 25 },
      ),
      async (ops) => {
        const w = await makeWorld();
        let slip = 0;
        for (const o of ops) {
          const d = new Date(Date.UTC(2026, 2, 2 + o.day)).toISOString().slice(0, 10);
          w.clock.set(d);
          try {
            if (o.op === 'cash')
              recordFee(w.collector, {
                stallId: w.stalls[o.stall] as number,
                kind: 'day',
                channel: 'cash',
                sourceRef: ref(),
                mode: o.mode,
                collectorId: w.users.c1,
              });
            else {
              const row = cashAwaiting(w.db, w.marketId).rows.find((r) => r.forDate === d);
              if (row)
                bank(
                  w,
                  Math.max(0, row.outstandingKes - o.short),
                  `SLIP-${(slip += 1)}`,
                  'checked',
                  d,
                );
            }
          } catch (e) {
            assert.ok(e instanceof HttpError);
          }
        }
        assert.deepEqual(
          verifyBooks(w.db).checks.filter((c) => !c.ok),
          [],
        );
      },
    ),
    { numRuns: 30 },
  );
});

test('property: one bank slip of any size always satisfies banked plus variance equals expected', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 400 }), async (banked) => {
      const w = await makeWorld();
      for (const s of ['A1', 'A2', 'A3']) cash(w, s);
      const row = bank(w, banked, 'SLIP-P', 'recorded');
      assert.equal(row.bankedKes + row.varianceKes, 200);
      assert.equal(row.expectedKes, 200);
      books(w);
    }),
    { numRuns: 30 },
  );
});
