import { isKes, MAX_KES } from '../../shared/money.ts';
import { isDate, isPeriod } from '../../shared/time.ts';
import { badRequest } from './errors.ts';

type Obj = Record<string, unknown>;

/** A JSON object body, or a 400. */
export function asObject(value: unknown): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('Send a JSON object.');
  }
  return value as Obj;
}

/** Refuse keys that are not expected, so a typo or a smuggled field is an error and not silently ignored. */
export function only(o: Obj, allowed: readonly string[]): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw badRequest(`Unexpected field "${k}".`, k);
  }
}

export function str(
  o: Obj,
  key: string,
  opts: { min?: number; max?: number; optional?: boolean } = {},
): string {
  const v = o[key];
  if (v === undefined || v === null) {
    if (opts.optional) return '';
    throw badRequest('This field is required.', key);
  }
  if (typeof v !== 'string') throw badRequest('Use text here.', key);
  const t = v.trim();
  const min = opts.min ?? (opts.optional ? 0 : 1);
  if (t.length < min)
    throw badRequest(min <= 1 ? 'This field is required.' : `Use at least ${min} characters.`, key);
  if (t.length > (opts.max ?? 200))
    throw badRequest(`Use at most ${opts.max ?? 200} characters.`, key);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t))
    throw badRequest('Remove the control characters.', key);
  return t;
}

export function oneOf<T extends string>(o: Obj, key: string, allowed: readonly T[]): T {
  const v = o[key];
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    throw badRequest(`Choose one of: ${allowed.join(', ')}.`, key);
  }
  return v as T;
}

export function kes(o: Obj, key: string, opts: { min?: number; max?: number } = {}): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw badRequest('Enter a whole number of shillings, without cents.', key);
  }
  if (!isKes(v) || v < (opts.min ?? 1)) {
    throw badRequest(
      `Enter an amount from KES ${opts.min ?? 1} up to KES ${(opts.max ?? MAX_KES).toLocaleString('en-KE')}.`,
      key,
    );
  }
  if (v > (opts.max ?? MAX_KES)) {
    throw badRequest(
      `The most allowed here is KES ${(opts.max ?? MAX_KES).toLocaleString('en-KE')}.`,
      key,
    );
  }
  return v;
}

export function int(o: Obj, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw badRequest(`Enter a whole number from ${min} to ${max}.`, key);
  }
  return v;
}

export function date(o: Obj, key: string, opts: { optional: true }): string | null;
export function date(o: Obj, key: string, opts?: { optional?: false }): string;
export function date(o: Obj, key: string, opts: { optional?: boolean } = {}): string | null {
  const v = o[key];
  if ((v === undefined || v === null || v === '') && opts.optional) return null;
  if (!isDate(v)) throw badRequest('Use a date like 2026-11-28.', key);
  return v;
}

export const isDateText = (s: unknown): s is string => isDate(s);

export function period(o: Obj, key: string): string {
  const v = o[key];
  if (!isPeriod(v)) throw badRequest('Use a month like 2026-11.', key);
  return v;
}

export function id(value: unknown, field = 'id'): number {
  const n = typeof value === 'string' && /^\d{1,12}$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1)
    throw badRequest('That id is not valid.', field);
  return n;
}

export function bool(o: Obj, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw badRequest('Send true or false.', key);
  return v;
}
