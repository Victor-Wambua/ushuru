import {
  isMarketDay,
  PERIOD_LABEL,
  STALL_TYPE_LABEL,
  type PeriodKind,
  type StallType,
} from '../../shared/fees.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { cashRows } from './banking.ts';
import type { Ctx } from './context.ts';
import { dailyFee, getMarket, loadFacts, stateOn, type StallState } from './register.ts';
import { assertMarket } from './scope.ts';

export interface RoundStall {
  id: number;
  no: string;
  sectionCode: string;
  sectionName: string;
  type: StallType;
  typeLabel: string;
  state: StallState;
  trader: string | null;
  phoneMasked: string | null;
  hasPhone: boolean;
  feeKes: number;
  /** Set when the stall is paid: what covers it. */
  paid: {
    receiptNo: string;
    kindLabel: string;
    channel: string;
    amountKes: number;
    paidOn: string;
  } | null;
  /** A prompt waiting for an answer, if any. */
  requestId: string | null;
}

export interface RoundSummary {
  date: string;
  cash: { count: number; amountKes: number };
  prompt: { count: number; amountKes: number };
  credit: { count: number; amountKes: number };
  held: { count: number; amountKes: number };
  unpaid: { count: number; feeKes: number };
  waitingPrompts: number;
  /** Cash this collector has taken and not yet banked. */
  cashToBankKes: number;
}

export interface RoundView {
  market: { id: number; code: string; name: string };
  date: string;
  marketDay: boolean;
  status: 'open' | 'acknowledged';
  acknowledgedAt: number | null;
  dayClosed: boolean;
  stalls: RoundStall[];
  summary: RoundSummary;
}

/** A collector's round for the day is created the first time it is needed. One per collector, market and day. */
export function ensureRound(
  ctx: Ctx,
  marketId: number,
): { id: number; status: 'open' | 'acknowledged'; acknowledgedAt: number | null } {
  const date = nairobiDate(ctx.now());
  const find = () =>
    get<{ id: number; status: 'open' | 'acknowledged'; acknowledged_at: number | null }>(
      ctx.db,
      'SELECT id, status, acknowledged_at FROM rounds WHERE market_id = ? AND collector_id = ? AND date = ?',
      marketId,
      ctx.actor.id,
      date,
    );
  const row =
    find() ??
    (() => {
      insert(
        ctx.db,
        `INSERT INTO rounds (market_id, collector_id, date, opened_at) VALUES (?,?,?,?)`,
        marketId,
        ctx.actor.id,
        date,
        ctx.now(),
      );
      return find();
    })();
  if (!row) throw new Error('A round could not be opened');
  return { id: row.id, status: row.status, acknowledgedAt: row.acknowledged_at };
}

export function summaryFor(
  db: Db,
  marketId: number,
  collectorId: number | null,
  date: string,
  unpaid: { count: number; feeKes: number },
): RoundSummary {
  const part = (channel: string) => {
    const r = get<{ n: number; a: number }>(
      db,
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_kes),0) AS a FROM payments WHERE market_id = ? AND biz_date = ? AND channel = ? AND is_test = 0 AND (? IS NULL OR collector_id = ?)`,
      marketId,
      date,
      channel,
      collectorId,
      collectorId,
    );
    return { count: r?.n ?? 0, amountKes: r?.a ?? 0 };
  };
  const held = get<{ n: number; a: number }>(
    db,
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount_kes),0) AS a FROM exceptions WHERE market_id = ? AND held = 1 AND status = 'open' AND date(raised_at / 1000 + 10800, 'unixepoch') = ? AND (? IS NULL OR collector_id = ?)`,
    marketId,
    date,
    collectorId,
    collectorId,
  );
  return {
    date,
    cash: part('cash'),
    prompt: part('prompt'),
    credit: part('credit'),
    held: { count: held?.n ?? 0, amountKes: held?.a ?? 0 },
    unpaid,
    waitingPrompts: scalar<number>(
      db,
      `SELECT COUNT(*) FROM payment_requests WHERE market_id = ? AND biz_date = ? AND status IN ('creating','pending') AND (? IS NULL OR collector_id = ?)`,
      [marketId, date, collectorId, collectorId],
      0,
    ),
    cashToBankKes: collectorId
      ? cashRows(db, marketId)
          .filter((r) => r.collectorId === collectorId)
          .reduce((a, r) => a + r.outstandingKes, 0)
      : 0,
  };
}

/** The stall list for today, with each stall paid, unpaid, exempt, waived or inactive, and the day's figures for this collector. */
export function roundView(ctx: Ctx, marketId: number): RoundView {
  assertMarket(ctx, marketId);
  const market = getMarket(ctx.db, marketId);
  const date = nairobiDate(ctx.now());
  const round = ctx.actor.role === 'collector' ? ensureRound(ctx, marketId) : null;
  const facts = loadFacts(ctx.db, market, date, date);
  const requests = new Map(
    all<{ stall_id: number; id: string }>(
      ctx.db,
      `SELECT stall_id, id FROM payment_requests WHERE market_id = ? AND status IN ('creating','pending')`,
      marketId,
    ).map((r) => [r.stall_id, r.id]),
  );
  const stalls: RoundStall[] = facts.stalls.map((s) => {
    const cov = facts.coverage.get(`${s.id}|${date}`);
    return {
      id: s.id,
      no: s.no,
      sectionCode: s.sectionCode,
      sectionName: s.sectionName,
      type: s.stallType,
      typeLabel: STALL_TYPE_LABEL[s.stallType],
      state: stateOn(facts, s, date),
      trader: s.traderName,
      phoneMasked: s.phoneMasked || null,
      hasPhone: s.hasPhone,
      feeKes: dailyFee(facts, s, date),
      paid: cov
        ? {
            receiptNo: cov.receiptNo,
            kindLabel: PERIOD_LABEL[cov.kind as PeriodKind],
            channel: cov.channel,
            amountKes: cov.amountKes,
            paidOn: cov.paidOn,
          }
        : null,
      requestId: requests.get(s.id) ?? null,
    };
  });
  const unpaid = stalls.filter((s) => s.state === 'unpaid' || s.state === 'pending');
  return {
    market: { id: market.id, code: market.code, name: market.name },
    date,
    marketDay: isMarketDay(facts.cal, date),
    status: round?.status ?? 'open',
    acknowledgedAt: round?.acknowledgedAt ?? null,
    dayClosed: !!get(
      ctx.db,
      `SELECT id FROM periods WHERE market_id = ? AND kind = 'day' AND key = ?`,
      marketId,
      date,
    ),
    stalls,
    summary: summaryFor(
      ctx.db,
      marketId,
      ctx.actor.role === 'collector' ? ctx.actor.id : null,
      date,
      {
        count: unpaid.length,
        feeKes: unpaid.reduce((a, s) => a + s.feeKes, 0),
      },
    ),
  };
}

/**
 * The collector signs off the day: they have seen their figures and agree they are what they took. A round with a
 * prompt still waiting cannot be signed off. Once signed off it is final, and no more cash can be added to it.
 */
export function acknowledgeRound(ctx: Ctx, marketId: number): RoundView {
  assertMarket(ctx, marketId);
  if (ctx.actor.role !== 'collector')
    throw forbidden('Only the collector signs off their own round.');
  tx(ctx.db, () => {
    const round = ensureRound(ctx, marketId);
    if (round.status === 'acknowledged')
      throw conflict('You have already signed off today.', 'already_signed_off');
    const view = roundView(ctx, marketId);
    if (view.summary.waitingPrompts > 0)
      throw conflict(
        `${view.summary.waitingPrompts} prompt${view.summary.waitingPrompts === 1 ? ' is' : 's are'} still waiting for an answer. Wait for them, or cancel them, before you sign off.`,
        'prompts_waiting',
      );
    run(
      ctx.db,
      `UPDATE rounds SET status = 'acknowledged', acknowledged_at = ?, summary = ? WHERE id = ?`,
      ctx.now(),
      JSON.stringify(view.summary),
      round.id,
    );
    audit(ctx, 'round.acknowledge', 'round', round.id, {
      cash: view.summary.cash.amountKes,
      prompt: view.summary.prompt.amountKes,
    });
  });
  return roundView(ctx, marketId);
}

/** Collectors who worked a day and have not signed it off: a round still open, or cash taken with no round signed. */
export const roundsOpenOn = (
  db: Db,
  marketId: number,
  date: string,
): { id: number; name: string }[] =>
  all<{ id: number; name: string }>(
    db,
    `SELECT u.id, u.name FROM users u
      WHERE u.id IN (
              SELECT collector_id FROM rounds WHERE market_id = ? AND date = ? AND status = 'open'
              UNION SELECT collector_id FROM payments WHERE market_id = ? AND biz_date = ? AND collector_id IS NOT NULL)
        AND u.id NOT IN (SELECT collector_id FROM rounds WHERE market_id = ? AND date = ? AND status = 'acknowledged')
      ORDER BY u.name`,
    marketId,
    date,
    marketId,
    date,
    marketId,
    date,
  );
