import { addDays, daysInMonth, lastOfPeriod, periodOf, startOfWeek, weekdayIndex } from './time.ts';

/**
 * The fee rules, as pure functions. Nothing here reads the clock or the database: the server loads the facts
 * and these functions decide. Every amount is a whole shilling; a fee is looked up, never computed from input,
 * so a collector cannot type a different amount.
 */
export const STALL_TYPES = ['mat', 'table', 'stall', 'kiosk'] as const;
export type StallType = (typeof STALL_TYPES)[number];
export const STALL_TYPE_LABEL: Record<StallType, string> = {
  mat: 'Mat on the ground',
  table: 'Table',
  stall: 'Covered stall',
  kiosk: 'Kiosk',
};

export const PERIOD_KINDS = ['day', 'week', 'month'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const PERIOD_LABEL: Record<PeriodKind, string> = {
  day: 'Daily fee',
  week: 'Weekly pass',
  month: 'Monthly pass',
};

export interface ScheduleRow {
  stallType: StallType;
  /** First Nairobi date this row applies to. */
  effectiveFrom: string;
  dailyKes: number;
  weeklyKes: number;
  monthlyKes: number;
}

/** The row in force on a date: the latest one that took effect on or before it. */
export function scheduleOn(
  rows: readonly ScheduleRow[],
  stallType: StallType,
  date: string,
): ScheduleRow | null {
  let best: ScheduleRow | null = null;
  for (const r of rows) {
    if (r.stallType !== stallType || r.effectiveFrom > date) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
  }
  return best;
}

export const priceOf = (row: ScheduleRow, kind: PeriodKind): number =>
  kind === 'day' ? row.dailyKes : kind === 'week' ? row.weeklyKes : row.monthlyKes;

export interface Calendar {
  /** Bit `weekdayIndex` is set for each weekday the market trades (Monday = bit 0). */
  tradingDays: number;
  holidays: ReadonlySet<string>;
  extraDays: ReadonlySet<string>;
}

export const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const tradingMask = (weekdays: readonly number[]): number =>
  weekdays.reduce((m, d) => m | (1 << d), 0);

export function isMarketDay(cal: Calendar, date: string): boolean {
  if (cal.holidays.has(date)) return false;
  return cal.extraDays.has(date) || (cal.tradingDays & (1 << weekdayIndex(date))) !== 0;
}

/**
 * The market days a payment covers, oldest first. A daily fee covers the day it is bought for. A weekly pass
 * covers the market days from the day it is bought to the end of that week (Sunday); a monthly pass, to the end
 * of that month. A pass is not pro-rated: it costs its schedule price whatever day it is bought.
 */
export function coverageWindow(kind: PeriodKind, date: string, cal: Calendar): string[] {
  const last =
    kind === 'day'
      ? date
      : kind === 'week'
        ? addDays(startOfWeek(date), 6)
        : lastOfPeriod(periodOf(date));
  const days: string[] = [];
  for (let d = date; d <= last; d = addDays(d, 1)) if (isMarketDay(cal, d)) days.push(d);
  return days;
}

/** The facts about one stall on one day that decide what is expected from it. */
export interface StallDay {
  marketDay: boolean;
  active: boolean;
  exempt: boolean;
  waived: boolean;
  /** The payment covering this day, if any: the date it was taken and what it cost. */
  covered: { paidOn: string; amountKes: number } | null;
  dailyFeeKes: number;
}

export type StallDayState = 'closed' | 'inactive' | 'exempt' | 'waived' | 'paid' | 'unpaid';

export function stallDayState(s: StallDay, date: string): StallDayState {
  if (!s.marketDay) return 'closed';
  if (!s.active) return 'inactive';
  if (s.exempt) return 'exempt';
  if (s.covered) return 'paid';
  if (s.waived) return 'waived';
  void date;
  return 'unpaid';
}

/**
 * What the county expects from a stall on a day. Nothing for a closed market, an inactive or exempt stall, or a
 * waived stall that has not paid. A stall covered by a payment taken on an earlier day (a pass) is already
 * counted on that day, so it expects nothing again. A stall that paid today counts what it paid (so a pass
 * counts once, on the day it is bought). Otherwise the daily fee.
 */
export function expectedKes(s: StallDay, date: string): number {
  const state = stallDayState(s, date);
  if (state === 'paid') return s.covered && s.covered.paidOn === date ? s.covered.amountKes : 0;
  return state === 'unpaid' ? s.dailyFeeKes : 0;
}

/** Collection rate as a whole percent, rounded half up; 100 when nothing was expected. */
export function ratePercent(collected: number, expected: number): number {
  if (expected <= 0) return 100;
  return Math.floor((200 * collected + expected) / (2 * expected));
}

export { daysInMonth };
