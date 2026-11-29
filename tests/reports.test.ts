import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { scalar } from '../server/db/core.ts';
import { recordFee, type RecordInput } from '../server/domain/charge.ts';
import { refundReceipt } from '../server/domain/exceptions.ts';
import { dashboard, rangeOf } from '../server/domain/reports.ts';
import { roundView } from '../server/domain/rounds.ts';
import { addExemption, addWaiver, setStallStatus } from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

const take = (w: World, stall: string, over: Partial<RecordInput> = {}) =>
  recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c1,
    ...over,
  });
const day = (w: World, date = '2026-03-02', view: 'day' | 'week' | 'month' = 'day') =>
  dashboard(w.supervisor, { marketId: w.marketId, view, date });

// A: A1 50, A2 50, A3 100, A4 100, A5 150.  B: B1 100, B2 150, B3 150, B4 200, B5 200.  Total KES 1,250.

test('expected is every chargeable stall times its fee: KES 1,250 for ten stalls on a trading day, 0 on Sunday', async () => {
  const w = await makeWorld();
  const d = day(w);
  assert.equal(d.totals.expectedKes, 1250);
  assert.equal(d.totals.collectedKes, 0);
  assert.equal(d.totals.ratePercent, 0);
  assert.equal(d.counts.unpaid, 10);
  assert.equal(day(w, '2026-03-08').totals.expectedKes, 0, 'the market does not trade on Sunday');
  assert.equal(day(w, '2026-03-08').totals.ratePercent, 100, 'nothing expected, nothing missing');
});

test('collected is the journal: by channel, by collector and by section, and the rate follows', async () => {
  const w = await makeWorld();
  take(w, 'A1');
  take(w, 'A3');
  take(w, 'B1', { collectorId: w.users.c2 });
  take(w, 'B2', { channel: 'prompt', mode: 'taken', amountKes: 150, mpesaReceipt: 'ABC12345' });
  const d = day(w);
  assert.equal(d.totals.collectedKes, 400);
  assert.deepEqual(d.totals.byChannel, { prompt: 150, cash: 250, credit: 0 });
  assert.equal(d.totals.ratePercent, 32);
  assert.deepEqual(
    d.byCollector.map((c) => [c.name, c.totalKes, c.count]),
    [
      ['collector1', 300, 3],
      ['collector2', 100, 1],
    ],
  );
  assert.deepEqual(
    d.sections.map((s) => [s.code, s.expectedKes, s.collectedKes, s.unpaidStallDays]),
    [
      ['A', 450, 150, 3],
      ['B', 800, 250, 3],
    ],
  );
  assert.equal(d.unpaid.length, 6);
  assert.ok(d.unpaid.every((u) => u.feeKes > 0 && !('phone' in u)));
  assert.equal(
    d.totals.collectedKes,
    scalar<number>(
      w.db,
      "SELECT SUM(amount_kes) FROM journal_lines WHERE account = '4100' AND side = 'C'",
      [],
      0,
    ),
    'collected equals the sum of journal entries',
  );
});

test('exemptions, waivers and inactive stalls reduce what is expected, and are counted, not hidden', async () => {
  const w = await makeWorld();
  addExemption(w.officer, {
    stallId: w.stalls['A2'] as number,
    fromDate: '2026-03-02',
    toDate: '2026-03-02',
    reason: 'Cleared by the officer',
  });
  setStallStatus(w.supervisor, w.stalls['B5'] as number, 'inactive', 'Trader has left');
  const d = day(w);
  assert.equal(d.totals.expectedKes, 1250 - 50 - 200);
  assert.deepEqual([d.counts.exempt, d.counts.inactive, d.counts.chargeable], [1, 1, 8]);
  addWaiver(w.officer, {
    marketId: w.marketId,
    sectionId: null,
    date: '2026-03-02',
    reason: 'Rain',
  });
  const waived = day(w);
  assert.equal(waived.totals.expectedKes, 0);
  assert.equal(waived.counts.waived, 8);
});

test('a stall that paid before a waiver still counts as expected and collected', async () => {
  const w = await makeWorld();
  take(w, 'A3');
  addWaiver(w.officer, {
    marketId: w.marketId,
    sectionId: null,
    date: '2026-03-02',
    reason: 'Rain',
  });
  const d = day(w);
  assert.equal(d.totals.expectedKes, 100);
  assert.equal(d.totals.collectedKes, 100);
});

test('a pass counts once, on the day it is bought, and the covered days then expect nothing from that stall', async () => {
  const w = await makeWorld();
  take(w, 'A3', { kind: 'week' });
  assert.equal(day(w).totals.expectedKes, 1250 - 100 + 500, 'A3 contributes the pass price today');
  assert.equal(day(w).totals.collectedKes, 500);
  const tuesday = day(w, '2026-03-03');
  assert.equal(
    tuesday.totals.expectedKes,
    1250 - 100,
    'covered by the pass, so nothing more is expected from A3',
  );
  assert.equal(tuesday.counts.paid, 1);
  const week = day(w, '2026-03-04', 'week');
  assert.equal(week.from, '2026-03-02');
  assert.equal(week.to, '2026-03-08');
  assert.equal(
    week.totals.expectedKes,
    1150 + 500 + 1150 * 5,
    'six trading days, the pass counted once',
  );
  assert.equal(week.days.length, 7);
  assert.equal(week.days.filter((x) => x.marketDay).length, 6);
});

test('week and month views sum the days; a month view covers the calendar month', async () => {
  const w = await makeWorld();
  take(w, 'A1');
  w.clock.set('2026-03-03');
  take(w, 'A1');
  const m = day(w, '2026-03-15', 'month');
  assert.equal(m.from, '2026-03-01');
  assert.equal(m.to, '2026-03-31');
  assert.equal(m.totals.collectedKes, 100);
  assert.equal(m.days.length, 31);
  assert.deepEqual(rangeOf('week', '2026-03-08'), { from: '2026-03-02', to: '2026-03-08' });
});

test('a refund is shown on the day it is made, and the rate uses what is left after it', async () => {
  const w = await makeWorld();
  const r = take(w, 'A3');
  if (r.outcome !== 'recorded') throw new Error('x');
  refundReceipt(w.officer, r.receiptId, 'Charged in error', null);
  const d = day(w);
  assert.equal(d.totals.collectedKes, 100);
  assert.equal(d.totals.refundsKes, 100);
  assert.equal(d.totals.netKes, 0);
  assert.equal(d.counts.unpaid, 10, 'the stall is unpaid again');
});

test('cash awaiting banking, variances and open exceptions appear on the dashboard', async () => {
  const w = await makeWorld();
  take(w, 'A1');
  take(w, 'A1', { mode: 'taken' });
  const d = day(w);
  assert.equal(d.cash.totalKes, 100, 'the held cash is still cash in the collector’s hands');
  assert.equal(d.exceptionsOpen, 1);
  assert.equal(d.variances.length, 0);
});

test('a supervisor sees only their market; an unassigned market is refused', async () => {
  const w = await makeWorld();
  assert.throws(
    () => dashboard(w.supervisor, { marketId: w.market2Id, view: 'day', date: '2026-03-02' }),
    (e: unknown) => e instanceof HttpError && e.code === 'forbidden',
  );
  assert.throws(
    () =>
      dashboard(w.supervisor, { marketId: w.marketId, view: 'year' as 'day', date: '2026-03-02' }),
    (e: unknown) => e instanceof HttpError,
  );
  assert.deepEqual(
    dashboard(w.officer, { marketId: w.marketId, view: 'day', date: '2026-03-02' }).markets.map(
      (m) => m.code,
    ),
    ['SKU', 'DRB'],
  );
});

test('the round shows each stall as paid, unpaid, exempt, waived, inactive or pending, in register order', async () => {
  const w = await makeWorld();
  take(w, 'A1');
  addExemption(w.officer, {
    stallId: w.stalls['A2'] as number,
    fromDate: '2026-03-02',
    toDate: '2026-03-03',
    reason: 'Cleared',
  });
  setStallStatus(w.supervisor, w.stalls['A4'] as number, 'inactive', 'Left');
  const r = roundView(w.collector, w.marketId);
  assert.deepEqual(r.stalls.map((s) => s.no).slice(0, 6), ['A1', 'A2', 'A3', 'A4', 'A5', 'B1']);
  assert.deepEqual(
    r.stalls.slice(0, 5).map((s) => s.state),
    ['paid', 'exempt', 'unpaid', 'inactive', 'unpaid'],
  );
  assert.equal(r.stalls[0]?.paid?.receiptNo, 'SKU-000001');
  assert.equal(r.marketDay, true);
  assert.equal(r.stalls[0]?.phoneMasked, '2547****101');
  assert.ok(!JSON.stringify(r).includes('0700000101'), 'the full number never leaves the server');
});

test('property: expected never goes below collected for a normal day of daily fees, and the rate stays within 0 to 100', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.subarray(['A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B2', 'B3', 'B4', 'B5']),
      async (paid) => {
        const w = await makeWorld();
        for (const s of paid) take(w, s);
        const d = day(w);
        assert.ok(d.totals.ratePercent >= 0 && d.totals.ratePercent <= 100);
        assert.ok(d.totals.collectedKes <= d.totals.expectedKes);
        assert.equal(d.counts.paid + d.counts.unpaid, 10);
        assert.equal(d.counts.paid, paid.length);
      },
    ),
    { numRuns: 25 },
  );
});
