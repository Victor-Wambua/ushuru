import {
  coverageWindow,
  PERIOD_KINDS,
  PERIOD_LABEL,
  priceOf,
  scheduleOn,
  type PeriodKind,
} from '../../shared/fees.ts';
import { formatKes } from '../../shared/money.ts';
import { formatDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';
import { issueReceipt } from './receipts.ts';
import {
  calendarFor,
  getMarket,
  getStall,
  isDayClosed,
  scheduleRows,
  type MarketRow,
  type StallRow,
} from './register.ts';

export type Channel = 'prompt' | 'cash' | 'credit';

/** Why a charge cannot be made. The code is stable (tests and the page use it); the message is for a person. */
export interface Block {
  code:
    | 'day_closed'
    | 'not_market_day'
    | 'stall_inactive'
    | 'stall_exempt'
    | 'market_waived'
    | 'already_paid'
    | 'pass_too_short'
    | 'no_fee'
    | 'request_in_flight'
    | 'round_signed_off'
    | 'no_credit';
  message: string;
}

export interface Plan {
  kind: PeriodKind;
  amountKes: number;
  /** The market days covered, oldest first. */
  window: string[];
}

const statusOf = (db: Db, stallId: number): { from: string; active: boolean }[] =>
  all<{ from_date: string; status: string }>(
    db,
    'SELECT from_date, status FROM stall_status_log WHERE stall_id = ? ORDER BY from_date, id',
    stallId,
  ).map((r) => ({ from: r.from_date, active: r.status === 'active' }));

const activeAt = (log: { from: string; active: boolean }[], date: string): boolean => {
  let active = true;
  for (const s of log) if (s.from <= date) active = s.active;
  return active;
};

const exemptionAt = (db: Db, stallId: number, date: string): string | null =>
  get<{ reason: string }>(
    db,
    'SELECT reason FROM exemptions WHERE stall_id = ? AND from_date <= ? AND to_date >= ? LIMIT 1',
    stallId,
    date,
    date,
  )?.reason ?? null;

/** What a charge would cost and cover, or why it cannot be made. Reads only. */
export function planCharge(
  db: Db,
  market: MarketRow,
  stall: StallRow,
  kind: PeriodKind,
  bizDate: string,
): { plan: Plan; block: Block | null } {
  const cal = calendarFor(db, market);
  const row = scheduleOn(scheduleRows(db, market.id), stall.stallType, bizDate);
  const window = coverageWindow(kind, bizDate, cal);
  const plan: Plan = { kind, amountKes: row ? priceOf(row, kind) : 0, window };
  const block = ((): Block | null => {
    if (!row) return { code: 'no_fee', message: 'No fee has been set for this kind of stall yet.' };
    if (isDayClosed(db, market.id, bizDate))
      return {
        code: 'day_closed',
        message: `${formatDate(bizDate)} has been closed for this market.`,
      };
    if (window.length === 0 || (kind === 'day' && window[0] !== bizDate))
      return { code: 'not_market_day', message: 'The market is not trading on that day.' };
    if (kind !== 'day' && window.length < 2)
      return {
        code: 'pass_too_short',
        message: `A ${PERIOD_LABEL[kind].toLowerCase()} bought now would cover one market day only. Use the daily fee.`,
      };
    if (!activeAt(statusOf(db, stall.id), bizDate))
      return { code: 'stall_inactive', message: `Stall ${stall.no} is marked inactive.` };
    const exempt = exemptionAt(db, stall.id, bizDate);
    if (exempt) return { code: 'stall_exempt', message: `Stall ${stall.no} is exempt: ${exempt}.` };
    for (const d of window) {
      const hit = get<{ series: string; no: number }>(
        db,
        `SELECT r.series, r.no FROM coverage c JOIN receipts r ON r.id = c.receipt_id
          WHERE c.stall_id = ? AND c.date = ? AND c.released_at IS NULL`,
        stall.id,
        d,
      );
      if (hit)
        return {
          code: 'already_paid',
          message: `Stall ${stall.no} is already paid for ${formatDate(d)} (receipt ${hit.series}-${String(hit.no).padStart(6, '0')}). A second fee for the same day is not taken.`,
        };
    }
    const waived = get<{ reason: string }>(
      db,
      `SELECT reason FROM waivers WHERE market_id = ? AND date = ? AND (section_id IS NULL OR section_id = ?) LIMIT 1`,
      market.id,
      bizDate,
      stall.sectionId,
    );
    if (waived) return { code: 'market_waived', message: `No fee is due today: ${waived.reason}.` };
    return null;
  })();
  return { plan, block };
}

export const creditBalance = (db: Db, stallId: number): number =>
  scalar<number>(
    db,
    'SELECT COALESCE(SUM(amount_kes),0) FROM credits WHERE stall_id = ?',
    [stallId],
    0,
  );

export interface QuoteOption {
  kind: PeriodKind;
  label: string;
  amountKes: number;
  coversFrom: string | null;
  coversTo: string | null;
  marketDays: number;
  available: boolean;
  reason: string | null;
}

/** The three ways to pay for a stall today, with what each costs, what it covers and whether it is available. */
export function quoteOptions(
  db: Db,
  market: MarketRow,
  stall: StallRow,
  bizDate: string,
): QuoteOption[] {
  return PERIOD_KINDS.map((kind) => {
    const { plan, block } = planCharge(db, market, stall, kind, bizDate);
    return {
      kind,
      label: PERIOD_LABEL[kind],
      amountKes: plan.amountKes,
      coversFrom: plan.window[0] ?? null,
      coversTo: plan.window[plan.window.length - 1] ?? null,
      marketDays: plan.window.length,
      available: block === null,
      reason: block?.message ?? null,
    };
  });
}

export interface RecordInput {
  stallId: number;
  kind: PeriodKind;
  channel: Channel;
  /** Unique per payment: `gw:<provider>:<gateway id>`, `cash:<idempotency key>`, `credit:<idempotency key>`. */
  sourceRef: string;
  /** Prompt only: what the gateway was asked to charge. Cash and credit are looked up from the schedule. */
  amountKes?: number;
  /** `live`: the collector has not taken the money yet, so a conflict is refused. `taken`: the money is already in hand or gone, so a conflict is held for a person. */
  mode: 'live' | 'taken';
  /** When the money was taken, if not now (a round that was kept on the phone). */
  receivedAt?: number;
  /** The day the fee is for, if not the day the money arrived (a prompt that succeeds just after midnight). */
  bizDate?: string;
  collectorId?: number | null;
  mpesaReceipt?: string | null;
  payerMasked?: string | null;
  isTest?: boolean;
  note?: string;
}

export type RecordResult =
  | {
      outcome: 'recorded';
      idempotent: boolean;
      paymentId: number;
      receiptId: number;
      receiptNo: string;
      code: string;
      amountKes: number;
      isTest: boolean;
    }
  | {
      outcome: 'held';
      idempotent: boolean;
      exceptionId: number;
      reason: Block['code'];
      message: string;
    };

const receiptNo = (series: string, no: number) => `${series}-${String(no).padStart(6, '0')}`;

/**
 * Record a fee that has been paid. This is the only place a fee becomes revenue. In one transaction it checks the
 * rules, then writes the payment, the receipt, the days it covers and the journal entry. Repeating a source
 * reference returns the first result and writes nothing. A live refusal throws; money already taken that cannot be
 * applied is held for an officer instead of being lost or double counted.
 */
export function recordFee(ctx: Ctx, input: RecordInput): RecordResult {
  return tx(ctx.db, () => {
    const prior =
      get<{ id: number }>(
        ctx.db,
        'SELECT id FROM payments WHERE source_ref = ?',
        input.sourceRef,
      ) ??
      (input.mpesaReceipt && !input.isTest
        ? get<{ id: number }>(
            ctx.db,
            'SELECT id FROM payments WHERE mpesa_receipt = ? AND is_test = 0',
            input.mpesaReceipt,
          )
        : undefined);
    if (prior) return existing(ctx.db, prior.id);
    const priorEx = get<{ id: number; details: string }>(
      ctx.db,
      'SELECT id, details FROM exceptions WHERE source_ref = ?',
      input.sourceRef,
    );
    if (priorEx)
      return {
        outcome: 'held',
        idempotent: true,
        exceptionId: priorEx.id,
        reason: (priorEx.details.split(':')[0] ?? 'already_paid') as Block['code'],
        message: priorEx.details.split(':').slice(1).join(':').trim(),
      };

    const stall = getStall(ctx.db, input.stallId);
    const market = getMarket(ctx.db, stall.marketId);
    const receivedAt = input.receivedAt ?? ctx.now();
    const bizDate = input.bizDate ?? nairobiDate(receivedAt);
    const isTest = input.isTest === true;
    const { plan, block } = planCharge(ctx.db, market, stall, input.kind, bizDate);
    const amountKes =
      input.channel === 'prompt' ? (input.amountKes ?? plan.amountKes) : plan.amountKes;

    let refusal: Block | null = isTest ? null : block;
    if (!refusal && !isTest && input.channel === 'cash' && input.mode === 'live') {
      if (
        get(
          ctx.db,
          `SELECT id FROM payment_requests WHERE stall_id = ? AND status IN ('creating','pending')`,
          stall.id,
        )
      )
        refusal = {
          code: 'request_in_flight',
          message: `A prompt for stall ${stall.no} is still waiting for an answer. Wait for it, or cancel it, before taking cash.`,
        };
    }
    if (!refusal && !isTest && input.channel === 'cash' && input.collectorId) {
      if (
        get(
          ctx.db,
          `SELECT id FROM rounds WHERE market_id = ? AND collector_id = ? AND date = ? AND status = 'acknowledged'`,
          market.id,
          input.collectorId,
          bizDate,
        )
      )
        refusal = {
          code: 'round_signed_off',
          message: `Your round for ${formatDate(bizDate)} is already signed off, so cash cannot be added to it.`,
        };
    }
    if (!refusal && input.channel === 'credit') {
      const bal = creditBalance(ctx.db, stall.id);
      if (bal < amountKes)
        refusal = {
          code: 'no_credit',
          message: `Stall ${stall.no} has ${formatKes(bal)} of credit, which is less than ${formatKes(amountKes)}.`,
        };
    }
    if (!refusal && amountKes < 1)
      refusal = { code: 'no_fee', message: 'No fee has been set for this kind of stall yet.' };

    if (refusal) {
      if (input.mode === 'live' || input.channel === 'credit') {
        throw refusal.code === 'already_paid' || refusal.code === 'request_in_flight'
          ? conflict(refusal.message, refusal.code)
          : unprocessable(refusal.message, undefined, refusal.code);
      }
      return hold(ctx, market, stall, input, bizDate, amountKes, refusal);
    }

    const start = plan.window[0] ?? bizDate;
    const end = plan.window[plan.window.length - 1] ?? bizDate;
    const paymentId = insert(
      ctx.db,
      `INSERT INTO payments (market_id, stall_id, kind, start_date, biz_date, amount_kes, channel, is_test, collector_id, source_ref, mpesa_receipt, payer_masked, received_at, recorded_by, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      market.id,
      stall.id,
      input.kind,
      start,
      bizDate,
      amountKes,
      isTest ? 'prompt_test' : input.channel,
      isTest ? 1 : 0,
      input.collectorId ?? null,
      input.sourceRef,
      input.mpesaReceipt ?? null,
      input.payerMasked ?? null,
      receivedAt,
      ctx.actor.id,
      (input.note ?? '').slice(0, 200),
    );
    const receipt = issueReceipt(ctx, {
      paymentId,
      marketId: market.id,
      marketCode: market.code,
      stallId: stall.id,
      kind: input.kind,
      startDate: start,
      endDate: end,
      amountKes,
      isTest,
    });
    if (!isTest) {
      for (const d of plan.window)
        insert(
          ctx.db,
          'INSERT INTO coverage (stall_id, date, receipt_id, payment_id) VALUES (?,?,?,?)',
          stall.id,
          d,
          receipt.id,
          paymentId,
        );
      if (input.channel === 'credit')
        insert(
          ctx.db,
          `INSERT INTO credits (stall_id, amount_kes, kind, ref, at) VALUES (?,?,?,?,?)`,
          stall.id,
          -amountKes,
          'use',
          `payment:${paymentId}`,
          ctx.now(),
        );
      post(ctx, {
        kind: `fee_${input.channel}`,
        refType: 'payment',
        refId: paymentId,
        marketId: market.id,
        bizDate,
        collectorId: input.collectorId ?? null,
        channel: input.channel,
        memo: `Stall ${stall.no}, ${PERIOD_LABEL[input.kind]}`,
        lines: [
          {
            account:
              input.channel === 'cash' ? '1100' : input.channel === 'prompt' ? '1110' : '2100',
            side: 'D',
            amount: amountKes,
          },
          { account: '4100', side: 'C', amount: amountKes },
        ],
      });
    }
    audit(ctx, isTest ? 'fee.test_recorded' : 'fee.recorded', 'payment', paymentId, {
      stall: stall.no,
      market: market.code,
      kind: input.kind,
      channel: input.channel,
      amount: amountKes,
      receipt: receiptNo(receipt.series, receipt.no),
    });
    return {
      outcome: 'recorded',
      idempotent: false,
      paymentId,
      receiptId: receipt.id,
      receiptNo: receiptNo(receipt.series, receipt.no),
      code: receipt.code,
      amountKes,
      isTest,
    };
  });
}

function existing(db: Db, paymentId: number): RecordResult {
  const r = get<{
    id: number;
    series: string;
    no: number;
    amount_kes: number;
    is_test: number;
    mac: string;
  }>(
    db,
    `SELECT id, series, no, amount_kes, is_test, mac FROM receipts WHERE payment_id = ? AND reissue_of IS NULL`,
    paymentId,
  );
  if (!r) throw new Error('A payment has no receipt');
  return {
    outcome: 'recorded',
    idempotent: true,
    paymentId,
    receiptId: r.id,
    receiptNo: receiptNo(r.series, r.no),
    code: `${r.series}-${String(r.no).padStart(6, '0')}-${r.mac}`,
    amountKes: r.amount_kes,
    isTest: r.is_test === 1,
  };
}

/** Money has been taken that cannot become a fee. It is held, visibly, until an officer decides. */
function hold(
  ctx: Ctx,
  market: MarketRow,
  stall: StallRow,
  input: RecordInput,
  bizDate: string,
  amountKes: number,
  why: Block,
): RecordResult {
  const kind =
    why.code === 'day_closed' || why.code === 'round_signed_off'
      ? 'late_after_close'
      : 'overpayment';
  const id = insert(
    ctx.db,
    `INSERT INTO exceptions (kind, market_id, stall_id, source_ref, channel, mpesa_receipt, amount_kes, held, collector_id, period_kind, biz_date, phone_masked, details, raised_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    kind,
    market.id,
    stall.id,
    input.sourceRef,
    input.channel,
    input.mpesaReceipt ?? null,
    amountKes,
    1,
    input.collectorId ?? null,
    input.kind,
    bizDate,
    input.payerMasked ?? null,
    `${why.code}: ${why.message}`,
    ctx.now(),
  );
  post(ctx, {
    kind: `hold_${input.channel}`,
    refType: 'exception',
    refId: id,
    marketId: market.id,
    bizDate: nairobiDate(input.receivedAt ?? ctx.now()),
    collectorId: input.collectorId ?? null,
    channel: input.channel,
    memo: `Held: ${why.message}`.slice(0, 200),
    lines: [
      { account: input.channel === 'cash' ? '1100' : '1110', side: 'D', amount: amountKes },
      { account: '2100', side: 'C', amount: amountKes },
    ],
  });
  audit(ctx, 'fee.held', 'exception', id, {
    stall: stall.no,
    reason: why.code,
    amount: amountKes,
    channel: input.channel,
  });
  return {
    outcome: 'held',
    idempotent: false,
    exceptionId: id,
    reason: why.code,
    message: why.message,
  };
}
