/**
 * Time rules. Instants are stored as UTC milliseconds. Business days (agreement and due dates)
 * are Nairobi calendar dates written `YYYY-MM-DD`; a month is `YYYY-MM`.
 * Nairobi is UTC+3 all year with no daylight saving, so the arithmetic is exact. Nothing here
 * reads the system clock: callers pass `now` in (see `Clock`).
 */
export const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type Clock = () => number;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD_RE = /^(\d{4})-(\d{2})$/;

export function isDate(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function isPeriod(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = PERIOD_RE.exec(s);
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[1]) >= 2000;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Day number (days since 1970-01-01) of a calendar date. */
export function dayNumber(date: string): number {
  const m = DATE_RE.exec(date);
  if (!m || !isDate(date)) throw new RangeError(`not a date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

export function fromDayNumber(n: number): string {
  const t = new Date(n * DAY_MS);
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export const addDays = (date: string, n: number): string => fromDayNumber(dayNumber(date) + n);

/** Whole days from `a` to `b` (positive when b is later). */
export const daysBetween = (a: string, b: string): number => dayNumber(b) - dayNumber(a);

/** The Nairobi calendar date of an instant. */
export function nairobiDate(ms: number): string {
  return fromDayNumber(Math.floor((ms + NAIROBI_OFFSET_MS) / DAY_MS));
}

/** The instant of 00:00 Nairobi on a date. */
export const startOfNairobiDay = (date: string): number =>
  dayNumber(date) * DAY_MS - NAIROBI_OFFSET_MS;

export const periodOf = (date: string): string => date.slice(0, 7);
export const currentPeriod = (ms: number): string => periodOf(nairobiDate(ms));

export function daysInMonth(period: string): number {
  const m = PERIOD_RE.exec(period);
  if (!m || !isPeriod(period)) throw new RangeError(`not a period: ${period}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

export const firstOfPeriod = (period: string): string => `${period}-01`;
export const lastOfPeriod = (period: string): string => `${period}-${pad(daysInMonth(period))}`;

export function addMonths(period: string, n: number): string {
  const m = PERIOD_RE.exec(period);
  if (!m || !isPeriod(period)) throw new RangeError(`not a period: ${period}`);
  const index = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  return `${pad(Math.floor(index / 12), 4)}-${pad((index % 12) + 1)}`;
}

/**
 * The date `n` calendar months after `date`, on the same day of the month, clamped to the month's last
 * day (31 Jan + 1 month = 28 Feb, or 29 in a leap year). Always computed from the original date, never
 * from the previous result, so a monthly schedule does not drift: 31 Jan, 28 Feb, 31 Mar.
 */
export function addMonthsClamped(date: string, n: number): string {
  if (!isDate(date)) throw new RangeError(`not a date: ${date}`);
  const period = addMonths(periodOf(date), n);
  const day = Math.min(Number(date.slice(8, 10)), daysInMonth(period));
  return `${period}-${pad(day)}`;
}

/** 0 for Monday to 6 for Sunday. 1970-01-01 was a Thursday. */
export const weekdayIndex = (date: string): number => (((dayNumber(date) + 3) % 7) + 7) % 7;

/** The Monday on or before a date. */
export const startOfWeek = (date: string): string => addDays(date, -weekdayIndex(date));

const dateFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const dateTimeFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const monthFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

/** "28 Nov 2026" from a calendar date. */
export function formatDate(date: string): string {
  return dateFmt.format(new Date(startOfNairobiDay(date) + DAY_MS / 2));
}

/** "28 Nov 2026, 14:32" in Nairobi time from an instant. */
export const formatDateTime = (ms: number): string => `${dateTimeFmt.format(new Date(ms))} EAT`;

const weekdayFmt = new Intl.DateTimeFormat('en-KE', { timeZone: 'UTC', weekday: 'short' });

/** "Sat 28 Nov 2026": the weekday helps when someone is deciding which day to pay. */
export function formatDateLong(date: string): string {
  return `${weekdayFmt.format(new Date(`${date}T00:00:00Z`))} ${formatDate(date)}`;
}

/** "November 2026" from a period. */
export const formatPeriod = (period: string): string =>
  monthFmt.format(new Date(`${period}-01T00:00:00Z`));
