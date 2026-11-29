import { PERIOD_LABEL, type PeriodKind } from '../../shared/fees.ts';
import { reviewAdvice } from '../../shared/gateway.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { recordFee } from './charge.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';
import { issueReceipt, receiptStatus } from './receipts.ts';
import { getMarket, getStall, stallByNo } from './register.ts';
import { assertMarket } from './scope.ts';
import { setStallStatus } from './setup.ts';

export type ExceptionKind =
  'overpayment' | 'late_after_close' | 'gateway_review' | 'waiver_paid' | 'dispute' | 'stall_flag';

export const EXCEPTION_LABEL: Record<ExceptionKind, string> = {
  overpayment: 'Paid twice for the same stall and day',
  late_after_close: 'Money arrived after the day or round was closed',
  gateway_review: 'M-Pesa result that needs a person',
  waiver_paid: 'Paid before the market day was waived',
  dispute: 'Trader disputes a receipt',
  stall_flag: 'Stall may be inactive',
};

const REFUND_OR_CREDIT = [
  { id: 'refund', label: 'Refund', help: 'Pay the money back. It leaves the held balance.' },
  {
    id: 'credit',
    label: 'Keep as credit',
    help: 'Hold it for the stall. It can pay the next fee without a prompt.',
  },
];

/** What an officer may do with each kind, in plain words. */
export const RESOLUTIONS: Record<ExceptionKind, { id: string; label: string; help: string }[]> = {
  overpayment: REFUND_OR_CREDIT,
  late_after_close: REFUND_OR_CREDIT,
  gateway_review: [
    {
      id: 'apply',
      label: 'Apply the fee',
      help: 'Only if you can see the money in the M-Pesa statement. The fee is recorded once.',
    },
    { id: 'dismiss', label: 'No money found', help: 'Close it with a note. Nothing is recorded.' },
  ],
  waiver_paid: [
    {
      id: 'refund',
      label: 'Refund the receipt',
      help: 'The receipt is marked refunded and the stall is unpaid for that day again.',
    },
    {
      id: 'keep',
      label: 'Keep the payment',
      help: 'Close it with a note saying why the fee stands.',
    },
  ],
  dispute: [
    {
      id: 'refund',
      label: 'Refund the receipt',
      help: 'The receipt is marked refunded and the stall is unpaid for those days again.',
    },
    {
      id: 'move_stall',
      label: 'Move to the right stall',
      help: 'The money stays. A new receipt is issued for the stall that should have been charged.',
    },
    { id: 'no_change', label: 'No change', help: 'Close it with a note. The receipt stands.' },
  ],
  stall_flag: [
    {
      id: 'inactive',
      label: 'Mark the stall inactive',
      help: 'From today it expects no fee. The history is kept.',
    },
    { id: 'dismiss', label: 'Keep it active', help: 'Close the flag with a note.' },
  ],
};

export interface ExceptionView {
  id: number;
  kind: ExceptionKind;
  label: string;
  status: 'open' | 'resolved' | 'dismissed';
  marketId: number;
  marketCode: string;
  stallNo: string | null;
  amountKes: number;
  heldKes: number;
  channel: string | null;
  periodKind: PeriodKind | null;
  periodLabel: string | null;
  bizDate: string | null;
  mpesaReceipt: string | null;
  phoneMasked: string | null;
  details: string;
  advice: { why: string; steps: string[] } | null;
  receiptNo: string | null;
  raisedAt: number;
  resolution: string;
  resolutionNote: string;
  resolvedAt: number | null;
  options: { id: string; label: string; help: string }[];
}

interface Row {
  id: number;
  kind: ExceptionKind;
  status: ExceptionView['status'];
  market_id: number;
  code: string;
  stall_no: string | null;
  amount_kes: number;
  held: number;
  channel: string | null;
  period_kind: PeriodKind | null;
  biz_date: string | null;
  mpesa_receipt: string | null;
  phone_masked: string | null;
  details: string;
  rseries: string | null;
  rno: number | null;
  raised_at: number;
  resolution: string;
  resolution_note: string;
  resolved_at: number | null;
  request_flags: string | null;
}

const SELECT = `SELECT e.id, e.kind, e.status, e.market_id, m.code, s.no AS stall_no, e.amount_kes, e.held, e.channel, e.period_kind, e.biz_date,
    e.mpesa_receipt, e.phone_masked, e.details, r.series AS rseries, r.no AS rno, e.raised_at, e.resolution, e.resolution_note, e.resolved_at, pr.flags AS request_flags
  FROM exceptions e JOIN markets m ON m.id = e.market_id LEFT JOIN stalls s ON s.id = e.stall_id LEFT JOIN receipts r ON r.id = e.receipt_id
  LEFT JOIN payment_requests pr ON pr.exception_id = e.id`;

function toView(r: Row): ExceptionView {
  const flags = r.request_flags ? (JSON.parse(r.request_flags) as string[]) : [];
  return {
    id: r.id,
    kind: r.kind,
    label: EXCEPTION_LABEL[r.kind],
    status: r.status,
    marketId: r.market_id,
    marketCode: r.code,
    stallNo: r.stall_no,
    amountKes: r.amount_kes,
    heldKes: r.held === 1 && r.status === 'open' ? r.amount_kes : 0,
    channel: r.channel,
    periodKind: r.period_kind,
    periodLabel: r.period_kind ? PERIOD_LABEL[r.period_kind] : null,
    bizDate: r.biz_date,
    mpesaReceipt: r.mpesa_receipt,
    phoneMasked: r.phone_masked,
    details: r.details,
    advice: r.kind === 'gateway_review' ? reviewAdvice(flags) : null,
    receiptNo: r.rseries && r.rno ? `${r.rseries}-${String(r.rno).padStart(6, '0')}` : null,
    raisedAt: r.raised_at,
    resolution: r.resolution,
    resolutionNote: r.resolution_note,
    resolvedAt: r.resolved_at,
    options: RESOLUTIONS[r.kind],
  };
}

export function listExceptions(
  ctx: Ctx,
  status: 'open' | 'closed' | 'all' = 'open',
): ExceptionView[] {
  const markets = ctx.actor.marketIds;
  if (markets.length === 0) return [];
  const where =
    status === 'open' ? `e.status = 'open'` : status === 'closed' ? `e.status <> 'open'` : '1 = 1';
  return all<Row>(
    ctx.db,
    `${SELECT} WHERE e.market_id IN (${markets.map(() => '?').join(',')}) AND ${where} ORDER BY e.raised_at DESC, e.id DESC LIMIT 200`,
    ...markets,
  ).map(toView);
}

export const openExceptionCount = (ctx: Ctx, marketId?: number): number => {
  const markets = marketId ? [marketId] : ctx.actor.marketIds;
  return scalar<number>(
    ctx.db,
    `SELECT COUNT(*) FROM exceptions WHERE status = 'open' AND market_id IN (${markets.map(() => '?').join(',') || 'NULL'})`,
    markets,
    0,
  );
};

const cleanNote = (note: string): string => {
  const n = note.trim();
  if (n.length < 3)
    throw unprocessable('Write a short note saying why (at least 3 characters).', 'note');
  if (n.length > 300) throw unprocessable('Keep the note under 300 characters.', 'note');
  return n;
};

/** The account the money went to, so a refund comes back out of the same place. */
const refundAccount = (channel: string): '1110' | '1200' =>
  channel === 'prompt' ? '1110' : '1200';

/** Refund a recorded receipt: it is marked refunded, the days it covered are free again, and the money leaves revenue. Never edits the receipt. */
export function refundReceipt(
  ctx: Ctx,
  receiptId: number,
  note: string,
  exceptionId: number | null,
): number {
  return tx(ctx.db, () => {
    const r = get<{
      id: number;
      market_id: number;
      stall_id: number;
      amount_kes: number;
      is_test: number;
      payment_id: number;
    }>(
      ctx.db,
      'SELECT id, market_id, stall_id, amount_kes, is_test, payment_id FROM receipts WHERE id = ?',
      receiptId,
    );
    if (!r) throw notFound('We could not find that receipt.');
    assertMarket(ctx, r.market_id);
    if (receiptStatus(ctx.db, r.id, r.is_test === 1) !== 'valid')
      throw conflict('That receipt is not a valid receipt, so it cannot be refunded.', 'not_valid');
    const p = get<{ channel: string; biz_date: string }>(
      ctx.db,
      'SELECT channel, biz_date FROM payments WHERE id = ?',
      r.payment_id,
    );
    const today = nairobiDate(ctx.now());
    const adjId = insert(
      ctx.db,
      `INSERT INTO adjustments (kind, market_id, exception_id, receipt_id, amount_kes, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      'refund',
      r.market_id,
      exceptionId,
      r.id,
      r.amount_kes,
      note,
      ctx.actor.id,
      ctx.now(),
    );
    run(
      ctx.db,
      `UPDATE coverage SET released_at = ?, released_by = ?, release_ref = ? WHERE receipt_id = ? AND released_at IS NULL`,
      ctx.now(),
      ctx.actor.id,
      `refund:${adjId}`,
      r.id,
    );
    const channel = p?.channel ?? 'cash';
    if (channel === 'credit') {
      post(ctx, {
        kind: 'refund_to_credit',
        refType: 'adjustment',
        refId: adjId,
        marketId: r.market_id,
        bizDate: today,
        memo: note.slice(0, 200),
        lines: [
          { account: '5100', side: 'D', amount: r.amount_kes },
          { account: '2100', side: 'C', amount: r.amount_kes },
        ],
      });
      insert(
        ctx.db,
        'INSERT INTO credits (stall_id, amount_kes, kind, ref, at) VALUES (?,?,?,?,?)',
        r.stall_id,
        r.amount_kes,
        'add',
        `adjustment:${adjId}`,
        ctx.now(),
      );
    } else {
      post(ctx, {
        kind: 'refund',
        refType: 'adjustment',
        refId: adjId,
        marketId: r.market_id,
        bizDate: today,
        memo: note.slice(0, 200),
        lines: [
          { account: '5100', side: 'D', amount: r.amount_kes },
          { account: refundAccount(channel), side: 'C', amount: r.amount_kes },
        ],
      });
    }
    audit(ctx, 'adjustment.refund', 'receipt', r.id, {
      amount: r.amount_kes,
      adjustment: adjId,
      exception: exceptionId,
    });
    return adjId;
  });
}

/** A payment went against the wrong stall. The money stays; the old receipt is marked moved and a new one is issued for the right stall. */
export function moveReceipt(
  ctx: Ctx,
  receiptId: number,
  targetNo: string,
  note: string,
  exceptionId: number | null,
): number {
  return tx(ctx.db, () => {
    const r = get<{
      id: number;
      market_id: number;
      stall_id: number;
      amount_kes: number;
      is_test: number;
      payment_id: number;
      kind: PeriodKind;
      start_date: string;
      end_date: string;
    }>(
      ctx.db,
      'SELECT id, market_id, stall_id, amount_kes, is_test, payment_id, kind, start_date, end_date FROM receipts WHERE id = ?',
      receiptId,
    );
    if (!r) throw notFound('We could not find that receipt.');
    assertMarket(ctx, r.market_id);
    if (receiptStatus(ctx.db, r.id, r.is_test === 1) !== 'valid')
      throw conflict('That receipt is not a valid receipt, so it cannot be moved.', 'not_valid');
    const target = stallByNo(ctx.db, r.market_id, targetNo.trim());
    if (!target)
      throw unprocessable(
        `There is no stall ${targetNo.trim().toUpperCase()} in this market.`,
        'targetStall',
      );
    if (target.id === r.stall_id)
      throw unprocessable('That is the stall the receipt is already for.', 'targetStall');
    const dates = all<{ date: string }>(
      ctx.db,
      'SELECT date FROM coverage WHERE receipt_id = ? AND released_at IS NULL ORDER BY date',
      r.id,
    ).map((d) => d.date);
    for (const d of dates) {
      if (
        get(
          ctx.db,
          'SELECT id FROM coverage WHERE stall_id = ? AND date = ? AND released_at IS NULL',
          target.id,
          d,
        )
      )
        throw conflict(
          `Stall ${target.no} is already paid for ${d}, so the receipt cannot move there.`,
          'already_paid',
        );
      if (
        get(
          ctx.db,
          'SELECT id FROM exemptions WHERE stall_id = ? AND from_date <= ? AND to_date >= ?',
          target.id,
          d,
          d,
        )
      )
        throw conflict(`Stall ${target.no} is exempt on ${d}.`, 'stall_exempt');
    }
    const market = getMarket(ctx.db, r.market_id);
    const fresh = issueReceipt(ctx, {
      paymentId: r.payment_id,
      marketId: r.market_id,
      marketCode: market.code,
      stallId: target.id,
      kind: r.kind,
      startDate: r.start_date,
      endDate: r.end_date,
      amountKes: r.amount_kes,
      isTest: false,
      reissueOf: r.id,
    });
    const adjId = insert(
      ctx.db,
      `INSERT INTO adjustments (kind, market_id, exception_id, receipt_id, new_receipt_id, amount_kes, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      'move_stall',
      r.market_id,
      exceptionId,
      r.id,
      fresh.id,
      r.amount_kes,
      note,
      ctx.actor.id,
      ctx.now(),
    );
    run(
      ctx.db,
      `UPDATE coverage SET released_at = ?, released_by = ?, release_ref = ? WHERE receipt_id = ? AND released_at IS NULL`,
      ctx.now(),
      ctx.actor.id,
      `move:${adjId}`,
      r.id,
    );
    for (const d of dates)
      insert(
        ctx.db,
        'INSERT INTO coverage (stall_id, date, receipt_id, payment_id) VALUES (?,?,?,?)',
        target.id,
        d,
        fresh.id,
        r.payment_id,
      );
    audit(ctx, 'adjustment.move', 'receipt', r.id, {
      to: target.no,
      newReceipt: `${fresh.series}-${String(fresh.no).padStart(6, '0')}`,
      adjustment: adjId,
    });
    return adjId;
  });
}

export interface ResolveInput {
  resolution: string;
  note: string;
  /** For `move_stall`: the number of the stall that should have been charged. */
  targetStall?: string;
}

/**
 * Decide an exception. Money decisions belong to a revenue officer; a supervisor may only decide a stall flag. Every
 * decision needs a note, writes an adjustment or a journal entry where money moves, and is audited. A decided
 * exception is never reopened or edited.
 */
export function resolveException(ctx: Ctx, id: number, input: ResolveInput): ExceptionView {
  return tx(ctx.db, () => {
    const e = get<{
      id: number;
      kind: ExceptionKind;
      status: string;
      market_id: number;
      stall_id: number | null;
      receipt_id: number | null;
      channel: string | null;
      amount_kes: number;
      held: number;
    }>(
      ctx.db,
      'SELECT id, kind, status, market_id, stall_id, receipt_id, channel, amount_kes, held FROM exceptions WHERE id = ?',
      id,
    );
    if (!e) throw notFound('We could not find that item.');
    assertMarket(ctx, e.market_id);
    if (
      ctx.actor.role !== 'officer' &&
      !(e.kind === 'stall_flag' && ctx.actor.role === 'supervisor')
    )
      throw forbidden('Only a revenue officer decides what happens to money.');
    if (e.status !== 'open')
      throw conflict('That item has already been decided.', 'already_decided');
    const option = RESOLUTIONS[e.kind].find((o) => o.id === input.resolution);
    if (!option) throw unprocessable('Choose one of the offered decisions.', 'resolution');
    const note = cleanNote(input.note);
    const today = nairobiDate(ctx.now());
    let status: 'resolved' | 'dismissed' = 'resolved';

    switch (`${e.kind}:${input.resolution}`) {
      case 'overpayment:refund':
      case 'late_after_close:refund': {
        const adj = insert(
          ctx.db,
          `INSERT INTO adjustments (kind, market_id, exception_id, amount_kes, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`,
          'refund_held',
          e.market_id,
          e.id,
          e.amount_kes,
          note,
          ctx.actor.id,
          ctx.now(),
        );
        post(ctx, {
          kind: 'refund_held',
          refType: 'adjustment',
          refId: adj,
          marketId: e.market_id,
          bizDate: today,
          memo: note.slice(0, 200),
          lines: [
            { account: '2100', side: 'D', amount: e.amount_kes },
            { account: refundAccount(e.channel ?? 'cash'), side: 'C', amount: e.amount_kes },
          ],
        });
        break;
      }
      case 'overpayment:credit':
      case 'late_after_close:credit': {
        if (!e.stall_id)
          throw unprocessable('This item has no stall to hold credit for.', 'resolution');
        const adj = insert(
          ctx.db,
          `INSERT INTO adjustments (kind, market_id, exception_id, amount_kes, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`,
          'credit_held',
          e.market_id,
          e.id,
          e.amount_kes,
          note,
          ctx.actor.id,
          ctx.now(),
        );
        insert(
          ctx.db,
          'INSERT INTO credits (stall_id, amount_kes, kind, ref, at) VALUES (?,?,?,?,?)',
          e.stall_id,
          e.amount_kes,
          'add',
          `adjustment:${adj}`,
          ctx.now(),
        );
        break;
      }
      case 'gateway_review:apply': {
        const req = get<{
          id: string;
          provider: string;
          gateway_payment_id: string | null;
          kind: PeriodKind;
          biz_date: string;
          amount_kes: number;
          collector_id: number | null;
          receipt: string | null;
          phone_masked: string | null;
        }>(
          ctx.db,
          'SELECT id, provider, gateway_payment_id, kind, biz_date, amount_kes, collector_id, receipt, phone_masked FROM payment_requests WHERE exception_id = ?',
          e.id,
        );
        if (!req || !e.stall_id || !req.gateway_payment_id)
          throw conflict('That item has no payment to apply.', 'nothing_to_apply');
        if (req.provider === 'sandbox')
          throw conflict('A sandbox test is never applied to a fee.', 'sandbox');
        const r = recordFee(ctx, {
          stallId: e.stall_id,
          kind: req.kind,
          channel: 'prompt',
          amountKes: req.amount_kes,
          mode: 'taken',
          bizDate: req.biz_date,
          collectorId: req.collector_id,
          sourceRef: `gw:${req.provider}:${req.gateway_payment_id}`,
          mpesaReceipt: req.receipt,
          payerMasked: req.phone_masked,
          note: `Applied from review: ${note}`.slice(0, 200),
        });
        run(
          ctx.db,
          'UPDATE payment_requests SET payment_id = ? WHERE id = ? AND payment_id IS NULL',
          r.outcome === 'recorded' ? r.paymentId : null,
          req.id,
        );
        break;
      }
      case 'gateway_review:dismiss':
      case 'stall_flag:dismiss':
        status = 'dismissed';
        break;
      case 'waiver_paid:refund':
      case 'dispute:refund': {
        if (!e.receipt_id) throw conflict('That item has no receipt to refund.', 'no_receipt');
        refundReceipt(ctx, e.receipt_id, note, e.id);
        break;
      }
      case 'waiver_paid:keep':
      case 'dispute:no_change':
        status = 'dismissed';
        break;
      case 'dispute:move_stall': {
        if (!e.receipt_id) throw conflict('That item has no receipt to move.', 'no_receipt');
        if (!input.targetStall?.trim())
          throw unprocessable(
            'Enter the number of the stall that should have been charged.',
            'targetStall',
          );
        moveReceipt(ctx, e.receipt_id, input.targetStall, note, e.id);
        break;
      }
      case 'stall_flag:inactive': {
        if (!e.stall_id) throw conflict('That flag has no stall.', 'no_stall');
        setStallStatus(ctx, e.stall_id, 'inactive', note);
        break;
      }
      default:
        throw unprocessable('That decision does not apply to this kind of item.', 'resolution');
    }
    run(
      ctx.db,
      `UPDATE exceptions SET status = ?, resolution = ?, resolution_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
      status,
      input.resolution,
      note,
      ctx.actor.id,
      ctx.now(),
      e.id,
    );
    audit(ctx, 'exception.resolve', 'exception', e.id, {
      kind: e.kind,
      resolution: input.resolution,
      amount: e.amount_kes,
    });
    const row = get<Row>(ctx.db, `${SELECT} WHERE e.id = ?`, e.id) as Row;
    return toView(row);
  });
}

/** A trader or staff member reports a problem with a receipt. It joins the queue; nothing changes until an officer decides. */
export function raiseDispute(ctx: Ctx, receiptId: number, note: string): number {
  return tx(ctx.db, () => {
    const r = get<{
      id: number;
      market_id: number;
      stall_id: number;
      amount_kes: number;
      is_test: number;
    }>(
      ctx.db,
      'SELECT id, market_id, stall_id, amount_kes, is_test FROM receipts WHERE id = ?',
      receiptId,
    );
    if (!r) throw notFound('We could not find that receipt.');
    if (ctx.actor.role !== 'public') assertMarket(ctx, r.market_id);
    if (r.is_test === 1)
      throw conflict(
        'A sandbox test receipt is not a fee, so there is nothing to dispute.',
        'test_receipt',
      );
    const text = note.trim();
    if (text.length < 5) throw unprocessable('Say what is wrong in a few words.', 'note');
    if (text.length > 300) throw unprocessable('Keep it under 300 characters.', 'note');
    if (
      get(
        ctx.db,
        `SELECT id FROM exceptions WHERE kind = 'dispute' AND receipt_id = ? AND status = 'open'`,
        r.id,
      )
    )
      throw conflict(
        'A problem has already been reported for this receipt and is waiting for a person.',
        'already_reported',
      );
    const n = scalar<number>(
      ctx.db,
      `SELECT COUNT(*) FROM exceptions WHERE kind = 'dispute' AND receipt_id = ?`,
      [r.id],
      0,
    );
    const id = insert(
      ctx.db,
      `INSERT INTO exceptions (kind, market_id, stall_id, receipt_id, source_ref, amount_kes, details, raised_by, raised_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      'dispute',
      r.market_id,
      r.stall_id,
      r.id,
      `dispute:${r.id}:${n + 1}`,
      r.amount_kes,
      text,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'dispute.raise', 'exception', id, { receipt: r.id });
    return id;
  });
}

/** A collector's note that a stall looks closed or abandoned. A supervisor decides. */
export function flagStall(ctx: Ctx, stallId: number, reason: string): number {
  return tx(ctx.db, () => {
    const stall = getStall(ctx.db, stallId);
    assertMarket(ctx, stall.marketId);
    const text = reason.trim();
    if (text.length < 3) throw unprocessable('Say why in a few words.', 'reason');
    const today = nairobiDate(ctx.now());
    if (
      get(
        ctx.db,
        `SELECT id FROM exceptions WHERE kind = 'stall_flag' AND stall_id = ? AND status = 'open'`,
        stall.id,
      )
    )
      throw conflict(`Stall ${stall.no} has already been flagged.`, 'already_flagged');
    const id = insert(
      ctx.db,
      `INSERT INTO exceptions (kind, market_id, stall_id, source_ref, biz_date, details, raised_by, raised_at) VALUES (?,?,?,?,?,?,?,?)`,
      'stall_flag',
      stall.marketId,
      stall.id,
      `flag:${stall.id}:${ctx.now()}`,
      today,
      text.slice(0, 200),
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'stall.flag', 'exception', id, { stall: stall.no });
    return id;
  });
}
