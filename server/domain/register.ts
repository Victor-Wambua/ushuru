import {
  isMarketDay,
  scheduleOn,
  stallDayState,
  type Calendar,
  type ScheduleRow,
  type StallDay,
  type StallDayState,
  type StallType,
} from '../../shared/fees.ts';
import { all, get } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { notFound } from '../lib/errors.ts';

export interface MarketRow {
  id: number;
  code: string;
  name: string;
  tradingDays: number;
}

export function getMarket(db: Db, id: number): MarketRow {
  const m = get<MarketRow>(
    db,
    'SELECT id, code, name, trading_days AS tradingDays FROM markets WHERE id = ?',
    id,
  );
  if (!m) throw notFound('We could not find that market.');
  return m;
}

export const marketByCode = (db: Db, code: string): MarketRow | undefined =>
  get<MarketRow>(
    db,
    'SELECT id, code, name, trading_days AS tradingDays FROM markets WHERE code = ?',
    code.toUpperCase(),
  );

export const listMarkets = (db: Db): MarketRow[] =>
  all<MarketRow>(
    db,
    'SELECT id, code, name, trading_days AS tradingDays FROM markets ORDER BY name',
  );

export function calendarFor(db: Db, market: MarketRow): Calendar {
  const rows = all<{ date: string; kind: 'holiday' | 'extra' }>(
    db,
    'SELECT date, kind FROM market_calendar WHERE market_id = ?',
    market.id,
  );
  return {
    tradingDays: market.tradingDays,
    holidays: new Set(rows.filter((r) => r.kind === 'holiday').map((r) => r.date)),
    extraDays: new Set(rows.filter((r) => r.kind === 'extra').map((r) => r.date)),
  };
}

export const scheduleRows = (db: Db, marketId: number): ScheduleRow[] =>
  all<ScheduleRow>(
    db,
    `SELECT stall_type AS stallType, effective_from AS effectiveFrom, daily_kes AS dailyKes, weekly_kes AS weeklyKes, monthly_kes AS monthlyKes
       FROM fee_schedules WHERE market_id = ? ORDER BY effective_from`,
    marketId,
  );

export const isDayClosed = (db: Db, marketId: number, date: string): boolean =>
  !!get(
    db,
    `SELECT id FROM periods WHERE market_id = ? AND kind = 'day' AND key = ?`,
    marketId,
    date,
  );

export interface StallRow {
  id: number;
  marketId: number;
  sectionId: number;
  sectionCode: string;
  sectionName: string;
  no: string;
  stallType: StallType;
  traderId: number | null;
  traderName: string | null;
  phoneMasked: string | null;
  hasPhone: boolean;
}

type RawStall = Omit<StallRow, 'hasPhone'> & { hasPhone: number };

const STALL_SQL = `
  SELECT s.id, s.market_id AS marketId, s.section_id AS sectionId, sec.code AS sectionCode, sec.name AS sectionName,
         s.no, s.stall_type AS stallType, t.id AS traderId, t.first_name AS traderName, t.phone_masked AS phoneMasked,
         CASE WHEN t.phone_enc <> '' THEN 1 ELSE 0 END AS hasPhone
    FROM stalls s
    JOIN sections sec ON sec.id = s.section_id
    LEFT JOIN stall_assignments a ON a.stall_id = s.id AND a.to_date IS NULL
    LEFT JOIN traders t ON t.id = a.trader_id`;

const toStall = (r: RawStall): StallRow => ({ ...r, hasPhone: r.hasPhone === 1 });

export const stallsOf = (db: Db, marketId: number): StallRow[] =>
  all<RawStall>(
    db,
    `${STALL_SQL} WHERE s.market_id = ? ORDER BY sec.code, CAST(substr(s.no, 2) AS INTEGER)`,
    marketId,
  ).map(toStall);

export function getStall(db: Db, id: number): StallRow {
  const r = get<RawStall>(db, `${STALL_SQL} WHERE s.id = ?`, id);
  if (!r) throw notFound('We could not find that stall.');
  return toStall(r);
}

export function stallByNo(db: Db, marketId: number, no: string): StallRow | undefined {
  const r = get<RawStall>(
    db,
    `${STALL_SQL} WHERE s.market_id = ? AND s.no = ?`,
    marketId,
    no.toUpperCase(),
  );
  return r ? toStall(r) : undefined;
}

export interface CoveredBy {
  paidOn: string;
  amountKes: number;
  kind: 'day' | 'week' | 'month';
  channel: string;
  isTest: boolean;
  receiptId: number;
  paymentId: number;
  receiptNo: string;
  mpesaReceipt: string | null;
}

/** Everything needed to decide the state of any stall of one market over a range of dates. */
export interface Facts {
  market: MarketRow;
  cal: Calendar;
  schedules: ScheduleRow[];
  stalls: StallRow[];
  status: Map<number, { from: string; active: boolean }[]>;
  exemptions: Map<number, { from: string; to: string; reason: string }[]>;
  waivers: { sectionId: number | null; date: string; reason: string }[];
  coverage: Map<string, CoveredBy>;
  inflight: Set<number>;
}

export function loadFacts(db: Db, market: MarketRow, from: string, to: string): Facts {
  const stalls = stallsOf(db, market.id);
  const status = new Map<number, { from: string; active: boolean }[]>();
  for (const r of all<{ stall_id: number; from_date: string; status: string }>(
    db,
    `SELECT l.stall_id, l.from_date, l.status FROM stall_status_log l JOIN stalls s ON s.id = l.stall_id
      WHERE s.market_id = ? ORDER BY l.from_date, l.id`,
    market.id,
  )) {
    const list = status.get(r.stall_id) ?? [];
    list.push({ from: r.from_date, active: r.status === 'active' });
    status.set(r.stall_id, list);
  }
  const exemptions = new Map<number, { from: string; to: string; reason: string }[]>();
  for (const r of all<{ stall_id: number; from_date: string; to_date: string; reason: string }>(
    db,
    `SELECT e.stall_id, e.from_date, e.to_date, e.reason FROM exemptions e JOIN stalls s ON s.id = e.stall_id
      WHERE s.market_id = ? AND e.to_date >= ? AND e.from_date <= ?`,
    market.id,
    from,
    to,
  )) {
    const list = exemptions.get(r.stall_id) ?? [];
    list.push({ from: r.from_date, to: r.to_date, reason: r.reason });
    exemptions.set(r.stall_id, list);
  }
  const waivers = all<{ sectionId: number | null; date: string; reason: string }>(
    db,
    `SELECT section_id AS sectionId, date, reason FROM waivers WHERE market_id = ? AND date BETWEEN ? AND ?`,
    market.id,
    from,
    to,
  );
  const coverage = new Map<string, CoveredBy>();
  for (const r of all<{
    stall_id: number;
    date: string;
    paid_on: string;
    amount: number;
    kind: 'day' | 'week' | 'month';
    channel: string;
    is_test: number;
    receipt_id: number;
    payment_id: number;
    series: string;
    no: number;
    mpesa: string | null;
  }>(
    db,
    `SELECT c.stall_id, c.date, p.biz_date AS paid_on, p.amount_kes AS amount, p.kind, p.channel, p.is_test,
            r.id AS receipt_id, p.id AS payment_id, r.series, r.no, p.mpesa_receipt AS mpesa
       FROM coverage c
       JOIN payments p ON p.id = c.payment_id
       JOIN receipts r ON r.id = c.receipt_id
       JOIN stalls s ON s.id = c.stall_id
      WHERE c.released_at IS NULL AND s.market_id = ? AND c.date BETWEEN ? AND ?`,
    market.id,
    from,
    to,
  )) {
    coverage.set(`${r.stall_id}|${r.date}`, {
      paidOn: r.paid_on,
      amountKes: r.amount,
      kind: r.kind,
      channel: r.channel,
      isTest: r.is_test === 1,
      receiptId: r.receipt_id,
      paymentId: r.payment_id,
      receiptNo: `${r.series}-${String(r.no).padStart(6, '0')}`,
      mpesaReceipt: r.mpesa,
    });
  }
  const inflight = new Set(
    all<{ stall_id: number }>(
      db,
      `SELECT stall_id FROM payment_requests WHERE market_id = ? AND status IN ('creating','pending')`,
      market.id,
    ).map((r) => r.stall_id),
  );
  return {
    market,
    cal: calendarFor(db, market),
    schedules: scheduleRows(db, market.id),
    stalls,
    status,
    exemptions,
    waivers,
    coverage,
    inflight,
  };
}

/** Active unless the latest status change on or before the date says otherwise. A stall with no log is active. */
export function activeOn(facts: Facts, stallId: number, date: string): boolean {
  let active = true;
  for (const s of facts.status.get(stallId) ?? []) if (s.from <= date) active = s.active;
  return active;
}

export function exemptionOn(facts: Facts, stallId: number, date: string): string | null {
  return (
    (facts.exemptions.get(stallId) ?? []).find((e) => e.from <= date && date <= e.to)?.reason ??
    null
  );
}

export function waiverOn(facts: Facts, sectionId: number, date: string): string | null {
  return (
    facts.waivers.find(
      (w) => w.date === date && (w.sectionId === null || w.sectionId === sectionId),
    )?.reason ?? null
  );
}

export function dailyFee(facts: Facts, stall: StallRow, date: string): number {
  return scheduleOn(facts.schedules, stall.stallType, date)?.dailyKes ?? 0;
}

export function stallDay(facts: Facts, stall: StallRow, date: string): StallDay {
  const cov = facts.coverage.get(`${stall.id}|${date}`);
  return {
    marketDay: isMarketDay(facts.cal, date),
    active: activeOn(facts, stall.id, date),
    exempt: exemptionOn(facts, stall.id, date) !== null,
    waived: waiverOn(facts, stall.sectionId, date) !== null,
    // A sandbox test never covers a stall, so a covered day is always a real payment.
    covered: cov ? { paidOn: cov.paidOn, amountKes: cov.amountKes } : null,
    dailyFeeKes: dailyFee(facts, stall, date),
  };
}

export type StallState = StallDayState | 'pending';

/** The state shown on the round: like `stallDayState`, with "pending" for an unpaid stall whose prompt is in flight. */
export function stateOn(facts: Facts, stall: StallRow, date: string): StallState {
  const s = stallDayState(stallDay(facts, stall, date), date);
  return s === 'unpaid' && facts.inflight.has(stall.id) ? 'pending' : s;
}

/** A stall number that exists in the market, for the example under the pay form. The first stall of the first section. */
export const exampleStallNo = (db: Db, marketId: number): string | null =>
  get<{ no: string }>(
    db,
    `SELECT st.no AS no FROM stalls st JOIN sections se ON se.id = st.section_id
     WHERE st.market_id = ? ORDER BY se.code, CAST(substr(st.no, 2) AS INTEGER) LIMIT 1`,
    marketId,
  )?.no ?? null;
