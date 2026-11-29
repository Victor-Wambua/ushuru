import { STALL_TYPES, type StallType } from '../../shared/fees.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { encryptText, hmacHex } from '../lib/crypto.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { getMarket, getStall, isDayClosed, scheduleRows } from './register.ts';
import { assertMarket } from './scope.ts';

/** Set-up: markets, sections, stalls, traders, fee schedules, the calendar, waivers and exemptions. Every change is audited. */

export function addMarket(
  ctx: Ctx,
  m: { code: string; name: string; tradingDays: number },
): number {
  if (!/^[A-Z]{3}$/.test(m.code))
    throw unprocessable('Use three capital letters for the market code.', 'code');
  if (!Number.isInteger(m.tradingDays) || m.tradingDays < 1 || m.tradingDays > 127)
    throw unprocessable('Choose at least one trading day.', 'tradingDays');
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM markets WHERE code = ?', m.code))
      throw conflict('That market code is taken.', 'duplicate_code');
    const id = insert(
      ctx.db,
      'INSERT INTO markets (code, name, trading_days) VALUES (?,?,?)',
      m.code,
      m.name,
      m.tradingDays,
    );
    audit(ctx, 'market.create', 'market', id, { code: m.code });
    return id;
  });
}

export function addSection(ctx: Ctx, marketId: number, code: string, name: string): number {
  assertMarket(ctx, marketId);
  if (!/^[A-Z]$/.test(code)) throw unprocessable('Use one capital letter for the section.', 'code');
  return tx(ctx.db, () => {
    getMarket(ctx.db, marketId);
    if (get(ctx.db, 'SELECT id FROM sections WHERE market_id = ? AND code = ?', marketId, code))
      throw conflict('That section letter is taken in this market.', 'duplicate_code');
    const id = insert(
      ctx.db,
      'INSERT INTO sections (market_id, code, name) VALUES (?,?,?)',
      marketId,
      code,
      name,
    );
    audit(ctx, 'section.create', 'section', id, { marketId, code });
    return id;
  });
}

export interface NewStall {
  marketId: number;
  /** Stall number, for example A12. Its letter is the section. */
  no: string;
  stallType: StallType;
  trader?: { firstName: string; phone?: string };
}

/** Register a stall, with its trader's first name and, if given, phone (stored encrypted, shown masked). */
export async function addStall(ctx: Ctx, s: NewStall): Promise<number> {
  assertMarket(ctx, s.marketId);
  const no = s.no.trim().toUpperCase();
  if (!/^[A-Z][0-9]{1,3}$/.test(no))
    throw unprocessable('Use a letter then 1 to 3 digits, like A12.', 'no');
  if (!STALL_TYPES.includes(s.stallType))
    throw unprocessable('Choose a kind of stall.', 'stallType');
  let phone: { masked: string; hash: string; enc: string } | null = null;
  if (s.trader?.phone) {
    const p = normalisePhone(s.trader.phone);
    if (!p) throw unprocessable('Enter a Safaricom number like 0712 345 678.', 'phone');
    phone = {
      masked: maskPhone(p),
      hash: await hmacHex(ctx.keys.phoneHash, p),
      enc: await encryptText(ctx.keys.phoneEnc, p),
    };
  }
  return tx(ctx.db, () => {
    getMarket(ctx.db, s.marketId);
    const section = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM sections WHERE market_id = ? AND code = ?',
      s.marketId,
      no.slice(0, 1),
    );
    if (!section)
      throw unprocessable(`There is no section ${no.slice(0, 1)} in this market.`, 'no');
    if (get(ctx.db, 'SELECT id FROM stalls WHERE market_id = ? AND no = ?', s.marketId, no))
      throw conflict(`Stall ${no} already exists in this market.`, 'duplicate_stall');
    const now = ctx.now();
    const id = insert(
      ctx.db,
      'INSERT INTO stalls (market_id, section_id, no, stall_type, created_at) VALUES (?,?,?,?,?)',
      s.marketId,
      section.id,
      no,
      s.stallType,
      now,
    );
    insert(
      ctx.db,
      `INSERT INTO stall_status_log (stall_id, from_date, status, reason, changed_by, at) VALUES (?,?,?,?,?,?)`,
      id,
      '2000-01-01',
      'active',
      'Registered',
      ctx.actor.id,
      now,
    );
    if (s.trader) {
      const tid = insert(
        ctx.db,
        'INSERT INTO traders (first_name, phone_masked, phone_hash, phone_enc, created_at) VALUES (?,?,?,?,?)',
        s.trader.firstName,
        phone?.masked ?? '',
        phone?.hash ?? '',
        phone?.enc ?? '',
        now,
      );
      insert(
        ctx.db,
        'INSERT INTO stall_assignments (stall_id, trader_id, from_date) VALUES (?,?,?)',
        id,
        tid,
        nairobiDate(now),
      );
    }
    audit(ctx, 'stall.create', 'stall', id, { market: s.marketId, no, type: s.stallType });
    return id;
  });
}

/**
 * Remove a trader's personal data: name, masked and hashed phone and the encrypted number. The stall, its receipts
 * and its money stay, because the county still owes the record of what was paid.
 */
export function eraseTrader(ctx: Ctx, traderId: number): void {
  tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM traders WHERE id = ?', traderId))
      throw notFound('We could not find that trader.');
    run(
      ctx.db,
      `UPDATE traders SET first_name = 'Removed', phone_masked = '', phone_hash = '', phone_enc = '', erased_at = ? WHERE id = ?`,
      ctx.now(),
      traderId,
    );
    audit(ctx, 'trader.erase', 'trader', traderId, {});
  });
}

export interface NewSchedule {
  marketId: number;
  stallType: StallType;
  effectiveFrom: string;
  dailyKes: number;
  weeklyKes: number;
  monthlyKes: number;
}

/**
 * A new fee schedule row. A fee never changes in the middle of a day, so once a stall type has a schedule, a
 * change must take effect after today. A pass must cost at least the daily fee, and a month at least a week.
 */
export function addSchedule(ctx: Ctx, s: NewSchedule): number {
  assertMarket(ctx, s.marketId);
  if (!STALL_TYPES.includes(s.stallType))
    throw unprocessable('Choose a kind of stall.', 'stallType');
  for (const [field, v] of [
    ['dailyKes', s.dailyKes],
    ['weeklyKes', s.weeklyKes],
    ['monthlyKes', s.monthlyKes],
  ] as const)
    if (!Number.isSafeInteger(v) || v < 1)
      throw unprocessable('Enter a whole number of shillings.', field);
  if (s.weeklyKes < s.dailyKes)
    throw unprocessable('A weekly pass cannot cost less than one day.', 'weeklyKes');
  if (s.monthlyKes < s.weeklyKes)
    throw unprocessable('A monthly pass cannot cost less than a weekly pass.', 'monthlyKes');
  return tx(ctx.db, () => {
    getMarket(ctx.db, s.marketId);
    const today = nairobiDate(ctx.now());
    const has = scheduleRows(ctx.db, s.marketId).some((r) => r.stallType === s.stallType);
    if (has && s.effectiveFrom <= today)
      throw unprocessable(
        'A new fee starts tomorrow at the earliest, so nobody is charged two different amounts on one day.',
        'effectiveFrom',
        'effective_in_past',
      );
    if (
      get(
        ctx.db,
        'SELECT id FROM fee_schedules WHERE market_id = ? AND stall_type = ? AND effective_from = ?',
        s.marketId,
        s.stallType,
        s.effectiveFrom,
      )
    )
      throw conflict(
        'A fee already starts on that date for this kind of stall.',
        'duplicate_schedule',
      );
    const id = insert(
      ctx.db,
      `INSERT INTO fee_schedules (market_id, stall_type, effective_from, daily_kes, weekly_kes, monthly_kes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      s.marketId,
      s.stallType,
      s.effectiveFrom,
      s.dailyKes,
      s.weeklyKes,
      s.monthlyKes,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'schedule.create', 'fee_schedule', id, { ...s });
    return id;
  });
}

export function addCalendarDay(
  ctx: Ctx,
  c: { marketId: number; date: string; kind: 'holiday' | 'extra'; note: string },
): number {
  assertMarket(ctx, c.marketId);
  return tx(ctx.db, () => {
    getMarket(ctx.db, c.marketId);
    if (isDayClosed(ctx.db, c.marketId, c.date))
      throw conflict('That day has been closed, so its calendar cannot change.', 'day_closed');
    if (
      get(
        ctx.db,
        'SELECT id FROM market_calendar WHERE market_id = ? AND date = ?',
        c.marketId,
        c.date,
      )
    )
      throw conflict('That date is already in the calendar.', 'duplicate_date');
    const id = insert(
      ctx.db,
      'INSERT INTO market_calendar (market_id, date, kind, note, created_by, created_at) VALUES (?,?,?,?,?,?)',
      c.marketId,
      c.date,
      c.kind,
      c.note,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'calendar.add', 'market_calendar', id, { ...c });
    return id;
  });
}

/** Mark a stall active or inactive from a date, with a reason, so the register stays current. Past days are not rewritten. */
export function setStallStatus(
  ctx: Ctx,
  stallId: number,
  status: 'active' | 'inactive',
  reason: string,
  fromDate?: string,
): void {
  tx(ctx.db, () => {
    const stall = getStall(ctx.db, stallId);
    assertMarket(ctx, stall.marketId);
    const today = nairobiDate(ctx.now());
    const from = fromDate ?? today;
    if (from < today)
      throw unprocessable('A stall cannot be changed for a day that has passed.', 'fromDate');
    if (isDayClosed(ctx.db, stall.marketId, from))
      throw conflict('That day has been closed.', 'day_closed');
    insert(
      ctx.db,
      'INSERT INTO stall_status_log (stall_id, from_date, status, reason, changed_by, at) VALUES (?,?,?,?,?,?)',
      stallId,
      from,
      status,
      reason,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, `stall.${status}`, 'stall', stallId, { from, reason });
  });
}

/** Exempt a stall for a range of dates, with a reason. Explicit, audited, never retroactive. */
export function addExemption(
  ctx: Ctx,
  e: { stallId: number; fromDate: string; toDate: string; reason: string },
): number {
  return tx(ctx.db, () => {
    const stall = getStall(ctx.db, e.stallId);
    assertMarket(ctx, stall.marketId);
    const today = nairobiDate(ctx.now());
    if (e.fromDate < today)
      throw unprocessable('An exemption cannot start on a day that has passed.', 'fromDate');
    if (e.toDate < e.fromDate) throw unprocessable('The end date is before the start.', 'toDate');
    const paid = get<{ date: string }>(
      ctx.db,
      `SELECT date FROM coverage WHERE stall_id = ? AND released_at IS NULL AND date BETWEEN ? AND ? LIMIT 1`,
      e.stallId,
      e.fromDate,
      e.toDate,
    );
    if (paid)
      throw conflict(
        `Stall ${stall.no} is already paid for ${paid.date}, so it cannot be exempt then.`,
        'already_paid',
      );
    const id = insert(
      ctx.db,
      'INSERT INTO exemptions (stall_id, from_date, to_date, reason, created_by, created_at) VALUES (?,?,?,?,?,?)',
      e.stallId,
      e.fromDate,
      e.toDate,
      e.reason,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'exemption.create', 'exemption', id, { stall: stall.no, ...e });
    return id;
  });
}

/**
 * Waive a market day, or one section of it (a market closed by rain). Unpaid stalls owe nothing that day. A stall
 * that paid before the waiver is not quietly kept: each such payment becomes an exception for an officer to
 * refund.
 */
export function addWaiver(
  ctx: Ctx,
  w: { marketId: number; sectionId: number | null; date: string; reason: string },
): { id: number; paidBefore: number } {
  assertMarket(ctx, w.marketId);
  return tx(ctx.db, () => {
    getMarket(ctx.db, w.marketId);
    const today = nairobiDate(ctx.now());
    if (w.date < today)
      throw unprocessable('A waiver cannot be added for a day that has passed.', 'date');
    if (isDayClosed(ctx.db, w.marketId, w.date))
      throw conflict('That day has been closed.', 'day_closed');
    if (
      w.sectionId !== null &&
      !get(
        ctx.db,
        'SELECT id FROM sections WHERE id = ? AND market_id = ?',
        w.sectionId,
        w.marketId,
      )
    )
      throw unprocessable('That section is not in this market.', 'sectionId');
    const id = insert(
      ctx.db,
      'INSERT INTO waivers (market_id, section_id, date, reason, created_by, created_at) VALUES (?,?,?,?,?,?)',
      w.marketId,
      w.sectionId,
      w.date,
      w.reason,
      ctx.actor.id,
      ctx.now(),
    );
    const paid = all<{
      receipt_id: number;
      stall_id: number;
      no: string;
      amount: number;
      channel: string;
    }>(
      ctx.db,
      `SELECT DISTINCT r.id AS receipt_id, s.id AS stall_id, s.no, p.amount_kes AS amount, p.channel
         FROM coverage c JOIN receipts r ON r.id = c.receipt_id JOIN payments p ON p.id = c.payment_id
         JOIN stalls s ON s.id = c.stall_id
        WHERE s.market_id = ? AND c.date = ? AND c.released_at IS NULL AND p.biz_date = ? AND p.is_test = 0
          AND (? IS NULL OR s.section_id = ?)`,
      w.marketId,
      w.date,
      w.date,
      w.sectionId,
      w.sectionId,
    );
    for (const p of paid)
      insert(
        ctx.db,
        `INSERT INTO exceptions (kind, market_id, stall_id, receipt_id, source_ref, channel, amount_kes, biz_date, details, raised_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        'waiver_paid',
        w.marketId,
        p.stall_id,
        p.receipt_id,
        `waiver:${id}:${p.receipt_id}`,
        p.channel,
        p.amount,
        w.date,
        `Stall ${p.no} paid before the waiver: ${w.reason}`,
        ctx.now(),
      );
    audit(ctx, 'waiver.create', 'waiver', id, { ...w, paidBefore: paid.length });
    return { id, paidBefore: paid.length };
  });
}
