import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StallType } from '../shared/fees.ts';
import { recordFee } from '../server/domain/charge.ts';
import { closeDay } from '../server/domain/closing.ts';
import { post } from '../server/domain/journal.ts';
import {
  addCalendarDay,
  addExemption,
  addMarket,
  addSchedule,
  addSection,
  addStall,
  addWaiver,
  setStallStatus,
} from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld } from './helpers.ts';

const refuses = async (fn: () => unknown, status: number, field?: string) => {
  await assert.rejects(
    async () => fn(),
    (e) =>
      e instanceof HttpError &&
      e.status === status &&
      (field === undefined || e.field === field || e.code === field),
  );
};

test('markets, sections and stalls refuse bad or duplicate set-up', async () => {
  const w = await makeWorld();
  const o = w.officer;
  await refuses(() => addMarket(o, { code: 'sk', name: 'X', tradingDays: 1 }), 422, 'code');
  await refuses(() => addMarket(o, { code: 'ABC', name: 'X', tradingDays: 0 }), 422, 'tradingDays');
  await refuses(
    () => addMarket(o, { code: 'ABC', name: 'X', tradingDays: 200 }),
    422,
    'tradingDays',
  );
  await refuses(
    () => addMarket(o, { code: 'SKU', name: 'Again', tradingDays: 1 }),
    409,
    'duplicate_code',
  );
  await refuses(() => addSection(o, w.marketId, 'a', 'x'), 422, 'code');
  await refuses(() => addSection(o, w.marketId, 'A', 'again'), 409, 'duplicate_code');
  await refuses(() => addStall(o, { marketId: w.marketId, no: 'zz', stallType: 'mat' }), 422, 'no');
  await refuses(
    () => addStall(o, { marketId: w.marketId, no: 'A9', stallType: 'boat' as StallType }),
    422,
    'stallType',
  );
  await refuses(
    () =>
      addStall(o, {
        marketId: w.marketId,
        no: 'A9',
        stallType: 'mat',
        trader: { firstName: 'Amina', phone: '123' },
      }),
    422,
    'phone',
  );
  await refuses(() => addStall(o, { marketId: w.marketId, no: 'Q1', stallType: 'mat' }), 422, 'no');
  await refuses(
    () => addStall(o, { marketId: w.marketId, no: 'A1', stallType: 'mat' }),
    409,
    'duplicate_stall',
  );
  const ok = await addStall(o, {
    marketId: w.marketId,
    no: 'A9',
    stallType: 'mat',
    trader: { firstName: 'Amina', phone: '0712345678' },
  });
  assert.ok(ok > 0);
});

test('a fee schedule must be sensible and can only change from tomorrow', async () => {
  const w = await makeWorld();
  const base = {
    marketId: w.marketId,
    stallType: 'mat' as StallType,
    effectiveFrom: '2026-03-10',
    dailyKes: 60,
    weeklyKes: 300,
    monthlyKes: 1000,
  };
  await refuses(
    () => addSchedule(w.officer, { ...base, stallType: 'boat' as StallType }),
    422,
    'stallType',
  );
  await refuses(() => addSchedule(w.officer, { ...base, dailyKes: 0.5 }), 422, 'dailyKes');
  await refuses(() => addSchedule(w.officer, { ...base, weeklyKes: 40 }), 422, 'weeklyKes');
  await refuses(() => addSchedule(w.officer, { ...base, monthlyKes: 100 }), 422, 'monthlyKes');
  await refuses(() => addSchedule(w.officer, { ...base, effectiveFrom: '2026-03-02' }), 422);
  assert.ok(addSchedule(w.officer, base) > 0);
  await refuses(() => addSchedule(w.officer, { ...base, dailyKes: 70 }), 409);
});

test('the calendar, stall status, exemptions and waivers refuse the past and closed days', async () => {
  const w = await makeWorld();
  const o = w.officer;
  const stall = w.stalls['A1']!;
  const day = {
    marketId: w.marketId,
    date: '2026-03-12',
    kind: 'holiday' as const,
    note: 'Public holiday',
  };
  assert.ok(addCalendarDay(o, day) > 0);
  await refuses(() => addCalendarDay(o, day), 409, 'duplicate_date');

  await refuses(
    () => setStallStatus(o, stall, 'inactive', 'Closed for repair', '2026-03-01'),
    422,
    'fromDate',
  );
  setStallStatus(o, stall, 'inactive', 'Closed for repair', '2026-03-05');

  await refuses(
    () =>
      addExemption(o, {
        stallId: stall,
        fromDate: '2026-03-01',
        toDate: '2026-03-04',
        reason: 'Illness',
      }),
    422,
    'fromDate',
  );
  await refuses(
    () =>
      addExemption(o, {
        stallId: w.stalls['A2']!,
        fromDate: '2026-03-09',
        toDate: '2026-03-04',
        reason: 'Illness',
      }),
    422,
    'toDate',
  );
  assert.ok(
    addExemption(o, {
      stallId: w.stalls['A2']!,
      fromDate: '2026-03-09',
      toDate: '2026-03-11',
      reason: 'Illness',
    }) > 0,
  );
  recordFee(w.collector, {
    stallId: w.stalls['A3']!,
    kind: 'day',
    channel: 'cash',
    sourceRef: 'exempt-paid-1',
    mode: 'live',
    collectorId: w.users.c1,
  });
  await refuses(
    () =>
      addExemption(o, {
        stallId: w.stalls['A3']!,
        fromDate: '2026-03-02',
        toDate: '2026-03-03',
        reason: 'Late',
      }),
    409,
    'already_paid',
  );

  await refuses(
    () =>
      addWaiver(o, { marketId: w.marketId, sectionId: null, date: '2026-03-01', reason: 'Fire' }),
    422,
    'date',
  );
  await refuses(
    () =>
      addWaiver(o, {
        marketId: w.marketId,
        sectionId: w.marketId + 50,
        date: '2026-03-04',
        reason: 'Fire',
      }),
    422,
    'sectionId',
  );
  assert.ok(
    addWaiver(o, { marketId: w.marketId, sectionId: null, date: '2026-03-04', reason: 'Fire' }).id >
      0,
  );

  closeDay(w.supervisor, {
    marketId: w.marketId,
    date: '2026-03-02',
    overrideNote: 'Collector went home ill',
  });
  await refuses(() => addCalendarDay(o, { ...day, date: '2026-03-02' }), 409, 'day_closed');
  await refuses(
    () =>
      addWaiver(o, { marketId: w.marketId, sectionId: null, date: '2026-03-02', reason: 'Late' }),
    409,
    'day_closed',
  );
});

test('the journal refuses unbalanced, tiny, unknown-account and non-whole entries', async () => {
  const w = await makeWorld();
  const entry = (lines: { account: never; side: 'D' | 'C'; amount: number }[]) =>
    post(w.officer, {
      kind: 'test',
      refType: 't',
      refId: 1,
      marketId: w.marketId,
      bizDate: '2026-03-02',
      lines,
    });
  assert.throws(() => entry([{ account: '1100' as never, side: 'D', amount: 5 }]), /at least two/);
  assert.throws(
    () =>
      entry([
        { account: '1100' as never, side: 'D', amount: 5 },
        { account: '4100' as never, side: 'C', amount: 6 },
      ]),
    /Unbalanced/,
  );
  assert.throws(
    () =>
      entry([
        { account: '1100' as never, side: 'D', amount: 0 },
        { account: '4100' as never, side: 'C', amount: 0 },
      ]),
    /positive whole/,
  );
  assert.throws(
    () =>
      entry([
        { account: '1100' as never, side: 'D', amount: 5.5 },
        { account: '4100' as never, side: 'C', amount: 5.5 },
      ]),
    /positive whole/,
  );
  assert.throws(
    () =>
      entry([
        { account: '9999' as never, side: 'D', amount: 5 },
        { account: '4100' as never, side: 'C', amount: 5 },
      ]),
    /Unknown account/,
  );
  assert.ok(
    entry([
      { account: '1100' as never, side: 'D', amount: 5 },
      { account: '4100' as never, side: 'C', amount: 5 },
    ]) > 0,
  );
});
