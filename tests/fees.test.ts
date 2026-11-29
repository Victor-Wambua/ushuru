import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import {
  coverageWindow,
  expectedKes,
  isMarketDay,
  priceOf,
  ratePercent,
  scheduleOn,
  stallDayState,
  tradingMask,
  type Calendar,
  type ScheduleRow,
  type StallDay,
} from '../shared/fees.ts';
import { addDays, lastOfPeriod, periodOf, startOfWeek, weekdayIndex } from '../shared/time.ts';

const MON_SAT: Calendar = {
  tradingDays: tradingMask([0, 1, 2, 3, 4, 5]),
  holidays: new Set(),
  extraDays: new Set(),
};

const dateArb = fc.integer({ min: 0, max: 365 * 4 }).map((n) => addDays('2025-01-01', n));
const calArb = fc.record({
  tradingDays: fc.integer({ min: 1, max: 127 }),
  holidays: fc.array(dateArb, { maxLength: 8 }).map((a) => new Set(a)),
  extraDays: fc.array(dateArb, { maxLength: 4 }).map((a) => new Set(a)),
});

test('a daily fee covers exactly the day it is bought for, and only when the market trades', () => {
  assert.deepEqual(coverageWindow('day', '2026-03-02', MON_SAT), ['2026-03-02']);
  assert.deepEqual(
    coverageWindow('day', '2026-03-01', MON_SAT),
    [],
    'Sunday: the market is closed',
  );
  const holiday: Calendar = { ...MON_SAT, holidays: new Set(['2026-03-02']) };
  assert.deepEqual(coverageWindow('day', '2026-03-02', holiday), []);
  const extra: Calendar = { ...MON_SAT, extraDays: new Set(['2026-03-01']) };
  assert.deepEqual(
    coverageWindow('day', '2026-03-01', extra),
    ['2026-03-01'],
    'an extra trading day counts',
  );
});

test('a weekly pass covers the market days from purchase to Sunday, a monthly pass to month end', () => {
  assert.deepEqual(coverageWindow('week', '2026-03-04', MON_SAT), [
    '2026-03-04',
    '2026-03-05',
    '2026-03-06',
    '2026-03-07',
  ]);
  assert.equal(coverageWindow('month', '2026-02-26', MON_SAT).at(-1), '2026-02-28');
  assert.equal(
    coverageWindow('month', '2026-03-01', MON_SAT).length,
    26,
    'March 2026 has 26 Monday-to-Saturday days',
  );
});

test('property: a window is ordered market days inside the right period, and starts no earlier than the purchase date', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('day', 'week', 'month' as const),
      dateArb,
      calArb,
      (kind, date, cal) => {
        const w = coverageWindow(kind, date, cal);
        for (let i = 0; i < w.length; i += 1) {
          const d = w[i] as string;
          assert.ok(isMarketDay(cal, d));
          assert.ok(d >= date);
          if (i > 0) assert.ok(d > (w[i - 1] as string));
          if (kind === 'day') assert.equal(d, date);
          if (kind === 'week') assert.ok(d <= addDays(startOfWeek(date), 6));
          if (kind === 'month') assert.equal(periodOf(d), periodOf(date));
          if (kind === 'month') assert.ok(d <= lastOfPeriod(periodOf(date)));
        }
        const end =
          kind === 'day'
            ? date
            : kind === 'week'
              ? addDays(startOfWeek(date), 6)
              : lastOfPeriod(periodOf(date));
        let expected = 0;
        for (let d = date; d <= end; d = addDays(d, 1)) if (isMarketDay(cal, d)) expected += 1;
        assert.equal(w.length, expected);
      },
    ),
    { numRuns: 400 },
  );
});

test('property: two passes bought on different days of one week overlap, so the second is refused by the one-fee rule', () => {
  fc.assert(
    fc.property(dateArb, fc.integer({ min: 1, max: 6 }), (date, later) => {
      const a = coverageWindow('week', date, MON_SAT);
      const b = coverageWindow('week', addDays(date, later), MON_SAT);
      const sameWeek = startOfWeek(date) === startOfWeek(addDays(date, later));
      const overlap = a.some((d) => b.includes(d));
      if (sameWeek && b.length > 0 && a.length > 0)
        assert.ok(overlap || (b[0] as string) > (a.at(-1) as string));
    }),
  );
});

const ROWS: ScheduleRow[] = [
  { stallType: 'mat', effectiveFrom: '2026-01-01', dailyKes: 50, weeklyKes: 250, monthlyKes: 900 },
  { stallType: 'mat', effectiveFrom: '2026-04-01', dailyKes: 60, weeklyKes: 300, monthlyKes: 1000 },
  {
    stallType: 'table',
    effectiveFrom: '2026-01-01',
    dailyKes: 100,
    weeklyKes: 500,
    monthlyKes: 1800,
  },
];

test('the schedule in force is the latest one that has started, and a fee is a lookup', () => {
  assert.equal(scheduleOn(ROWS, 'mat', '2026-03-31')?.dailyKes, 50);
  assert.equal(scheduleOn(ROWS, 'mat', '2026-04-01')?.dailyKes, 60, 'effective on its first day');
  assert.equal(scheduleOn(ROWS, 'mat', '2025-12-31'), null, 'before any schedule there is no fee');
  assert.equal(scheduleOn(ROWS, 'kiosk', '2026-03-01'), null);
  const row = scheduleOn(ROWS, 'table', '2026-03-01');
  assert.ok(row);
  assert.deepEqual(
    [priceOf(row, 'day'), priceOf(row, 'week'), priceOf(row, 'month')],
    [100, 500, 1800],
  );
});

test('property: every fee is a whole shilling and the amount never depends on anything but type, kind and date', () => {
  fc.assert(
    fc.property(dateArb, fc.constantFrom('mat', 'table' as const), (date, type) => {
      const row = scheduleOn(ROWS, type, date);
      if (!row) return;
      for (const k of ['day', 'week', 'month'] as const)
        assert.ok(Number.isSafeInteger(priceOf(row, k)) && priceOf(row, k) > 0);
    }),
  );
});

const base: StallDay = {
  marketDay: true,
  active: true,
  exempt: false,
  waived: false,
  covered: null,
  dailyFeeKes: 100,
};

test('expected revenue: unpaid counts the daily fee; closed, inactive, exempt and waived-unpaid count nothing', () => {
  const d = '2026-03-02';
  assert.equal(expectedKes(base, d), 100);
  assert.equal(expectedKes({ ...base, marketDay: false }, d), 0);
  assert.equal(expectedKes({ ...base, active: false }, d), 0);
  assert.equal(expectedKes({ ...base, exempt: true }, d), 0);
  assert.equal(expectedKes({ ...base, waived: true }, d), 0);
  assert.equal(stallDayState({ ...base, waived: true }, d), 'waived');
});

test('expected revenue: a stall that paid today counts what it paid; one covered by an earlier pass counts nothing', () => {
  const d = '2026-03-03';
  assert.equal(expectedKes({ ...base, covered: { paidOn: d, amountKes: 100 } }, d), 100);
  assert.equal(
    expectedKes({ ...base, covered: { paidOn: d, amountKes: 500 } }, d),
    500,
    'a pass counts once, the day it is bought',
  );
  assert.equal(expectedKes({ ...base, covered: { paidOn: '2026-03-02', amountKes: 500 } }, d), 0);
  assert.equal(
    expectedKes({ ...base, waived: true, covered: { paidOn: d, amountKes: 100 } }, d),
    100,
    'paid before a waiver still counts',
  );
});

test('property: expected is never negative and is zero whenever the stall owes nothing', () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.option(fc.record({ paidOn: dateArb, amountKes: fc.integer({ min: 1, max: 5000 }) }), {
        nil: null,
      }),
      fc.integer({ min: 0, max: 500 }),
      dateArb,
      (marketDay, active, exempt, waived, covered, fee, date) => {
        const e = expectedKes(
          { marketDay, active, exempt, waived, covered, dailyFeeKes: fee },
          date,
        );
        assert.ok(Number.isInteger(e) && e >= 0);
        if (!marketDay || !active || exempt) assert.equal(e, 0);
      },
    ),
  );
});

test('collection rate is a whole percent, rounded half up, and 100 when nothing was expected', () => {
  assert.equal(ratePercent(0, 0), 100);
  assert.equal(ratePercent(1, 3), 33);
  assert.equal(ratePercent(2, 3), 67);
  assert.equal(ratePercent(1, 2), 50);
  assert.equal(ratePercent(1, 8), 13, '12.5 rounds up');
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 10_000_000 }),
      fc.integer({ min: 1, max: 10_000_000 }),
      (c, e) => {
        const p = ratePercent(c, e);
        assert.ok(Number.isInteger(p) && p >= 0);
        assert.ok(
          Math.abs(p - (100 * c) / e) <= 0.5 + 1e-9,
          'within half a percent of the exact rate',
        );
        assert.ok(ratePercent(c + 1, e) >= p, 'more collected never lowers the rate');
      },
    ),
  );
});

test('weekday arithmetic the calendar relies on', () => {
  assert.equal(weekdayIndex('2026-03-02'), 0, 'Monday');
  assert.equal(weekdayIndex('2026-03-08'), 6, 'Sunday');
});
