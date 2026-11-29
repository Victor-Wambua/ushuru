import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get, run, scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { recordFee } from '../server/domain/charge.ts';
import { closeDay, closeMonth } from '../server/domain/closing.ts';
import { refundReceipt } from '../server/domain/exceptions.ts';
import { dashboard, reportSnapshot } from '../server/domain/reports.ts';
import { acknowledgeRound, ensureRound, roundView } from '../server/domain/rounds.ts';
import { addCalendarDay } from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

const cash = (w: World, stall: string, mode: 'live' | 'taken' = 'live') =>
  recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode,
    collectorId: w.users.c1,
  });
const rejects = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => e instanceof HttpError && e.code === code, code);

test('the collector’s end-of-day summary must be acknowledged, and a signed-off round takes no more cash', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  cash(w, 'A3');
  const before = roundView(w.collector, w.marketId);
  assert.equal(before.status, 'open');
  assert.equal(before.summary.cash.amountKes, 150);
  assert.equal(before.summary.cashToBankKes, 150);
  assert.equal(before.summary.unpaid.count, 8);
  assert.equal(acknowledgeRound(w.collector, w.marketId).status, 'acknowledged');
  rejects(() => acknowledgeRound(w.collector, w.marketId), 'already_signed_off');
  rejects(() => cash(w, 'A2'), 'round_signed_off');
  assert.equal(
    cash(w, 'A2', 'taken').outcome,
    'held',
    'cash already taken after sign-off is held, not lost',
  );
  assert.throws(() => run(w.db, "UPDATE rounds SET status = 'open'"), /final/);
});

test('a round cannot be signed off while one of its prompts is waiting', async () => {
  const w = await makeWorld();
  ensureRound(w.collector, w.marketId);
  run(
    w.db,
    `INSERT INTO payment_requests (id, market_id, stall_id, kind, biz_date, amount_kes, provider, idem_key, collector_id, status, created_at, updated_at, expires_at) VALUES ('SKU-A1-0302', ?, ?, 'day', '2026-03-02', 50, 'simulator', 'k', ?, 'pending', 1, 1, 2)`,
    w.marketId,
    w.stalls['A1'] as number,
    w.users.c1,
  );
  rejects(() => acknowledgeRound(w.collector, w.marketId), 'prompts_waiting');
});

test('only a collector signs off, and only for their own market', async () => {
  const w = await makeWorld();
  rejects(() => acknowledgeRound(w.supervisor, w.marketId), 'forbidden');
  rejects(() => roundView(w.as(w.actors.c3), w.marketId), 'forbidden');
});

test('closing a day needs sign-offs or a written reason, and no waiting prompt', async () => {
  const w = await makeWorld();
  cash(w, 'A1');
  rejects(
    () => closeDay(w.supervisor, { marketId: w.marketId, date: '2026-03-02' }),
    'rounds_open',
  );
  assert.equal(
    closeDay(w.supervisor, {
      marketId: w.marketId,
      date: '2026-03-02',
      overrideNote: 'Collector went home ill',
    }).key,
    '2026-03-02',
  );
  assert.equal(
    get<{ override_note: string }>(w.db, 'SELECT override_note FROM periods')?.override_note,
    'Collector went home ill',
  );
  rejects(
    () => closeDay(w.supervisor, { marketId: w.marketId, date: '2026-03-02' }),
    'already_closed',
  );
});

test('a day with a prompt still waiting cannot be closed', async () => {
  const w = await makeWorld();
  run(
    w.db,
    `INSERT INTO payment_requests (id, market_id, stall_id, kind, biz_date, amount_kes, provider, idem_key, status, created_at, updated_at, expires_at) VALUES ('SKU-A1-0302', ?, ?, 'day', '2026-03-02', 50, 'simulator', 'k', 'pending', 1, 1, 2)`,
    w.marketId,
    w.stalls['A1'] as number,
  );
  rejects(
    () =>
      closeDay(w.supervisor, {
        marketId: w.marketId,
        date: '2026-03-02',
        overrideNote: 'try anyway',
      }),
    'prompts_waiting',
  );
});

test('a day that has not started, or on which the market did not trade, cannot be closed', async () => {
  const w = await makeWorld();
  rejects(
    () => closeDay(w.supervisor, { marketId: w.marketId, date: '2026-03-03' }),
    'unprocessable',
  );
  w.clock.set('2026-03-08');
  rejects(
    () => closeDay(w.supervisor, { marketId: w.marketId, date: '2026-03-08' }),
    'unprocessable',
  );
});

test('a closed day is frozen: its figures do not change when a receipt is refunded afterwards, and late money is held, not added', async () => {
  const w = await makeWorld();
  const a = cash(w, 'A3');
  cash(w, 'A1');
  acknowledgeRound(w.collector, w.marketId);
  closeDay(w.supervisor, { marketId: w.marketId, date: '2026-03-02' });
  const snap = reportSnapshot(w.supervisor, w.marketId, 'day', '2026-03-02').snapshot as {
    figures: { collectedKes: number; closed: boolean };
  };
  assert.equal(snap.figures.collectedKes, 150);
  assert.equal(snap.figures.closed, true);
  if (a.outcome !== 'recorded') throw new Error('x');
  refundReceipt(w.officer, a.receiptId, 'Charged in error', null);
  const d = dashboard(w.supervisor, { marketId: w.marketId, view: 'day', date: '2026-03-02' });
  assert.equal(d.totals.collectedKes, 150, 'still the closed figures');
  assert.equal(
    d.totals.refundsKes,
    0,
    'the refund belongs to the day it was made, not to the closed day',
  );
  assert.equal(d.dayClosed, true);
  assert.equal(cash(w, 'A4', 'taken').outcome, 'held');
  assert.equal(
    dashboard(w.supervisor, { marketId: w.marketId, view: 'day', date: '2026-03-02' }).totals
      .collectedKes,
    150,
  );
  assert.deepEqual(
    verifyBooks(w.db).checks.filter((c) => !c.ok),
    [],
  );
});

test('a calendar change cannot touch a closed day', async () => {
  const w = await makeWorld();
  closeDay(w.supervisor, {
    marketId: w.marketId,
    date: '2026-03-02',
    overrideNote: 'No round today',
  });
  rejects(
    () =>
      addCalendarDay(w.officer, {
        marketId: w.marketId,
        date: '2026-03-02',
        kind: 'holiday',
        note: 'x',
      }),
    'day_closed',
  );
});

test('a month closes only after it has ended and every trading day in it is closed', async () => {
  const w = await makeWorld('2026-02-02');
  rejects(
    () => closeMonth(w.supervisor, { marketId: w.marketId, period: '2026-02' }),
    'unprocessable',
  );
  w.clock.set('2026-03-02');
  let err: unknown;
  try {
    closeMonth(w.supervisor, { marketId: w.marketId, period: '2026-02' });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof HttpError && err.code === 'days_open');
  assert.match(
    (err as HttpError).message,
    /24 trading days/,
    'February 2026 has 24 Monday-to-Saturday days',
  );
  for (let d = 1; d <= 28; d += 1) {
    const date = `2026-02-${String(d).padStart(2, '0')}`;
    w.clock.set(date);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) continue;
    closeDay(w.supervisor, { marketId: w.marketId, date, overrideNote: 'No collector rostered' });
  }
  w.clock.set('2026-03-02');
  assert.equal(closeMonth(w.supervisor, { marketId: w.marketId, period: '2026-02' }).kind, 'month');
  assert.equal(scalar(w.db, "SELECT COUNT(*) FROM periods WHERE kind = 'month'", [], 0), 1);
  rejects(
    () => closeMonth(w.supervisor, { marketId: w.marketId, period: '2026-02' }),
    'already_closed',
  );
  assert.equal(
    dashboard(w.supervisor, { marketId: w.marketId, view: 'month', date: '2026-02-10' })
      .monthClosed,
    true,
  );
});
