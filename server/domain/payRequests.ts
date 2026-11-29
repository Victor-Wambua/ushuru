import { PERIOD_LABEL, type PeriodKind } from '../../shared/fees.ts';
import {
  describeFlags,
  MOCK_GATEWAY_CAP_KES,
  reviewAdvice,
  SANDBOX_CHARGE_KES,
  type GatewayPayment,
  type GatewayStatus,
  type ProviderId,
} from '../../shared/gateway.ts';
import { formatKes } from '../../shared/money.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { GatewayError, type Gateway } from '../gateway/client.ts';
import { SCENARIOS } from '../gateway/simulator.ts';
import { decryptText, hmacHex, randomToken } from '../lib/crypto.ts';
import { conflict, notFound, tooMany, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { planCharge, recordFee, type Block } from './charge.ts';
import type { Ctx } from './context.ts';
import { receiptById, type VerifyView } from './receipts.ts';
import { getMarket, getStall, type StallRow } from './register.ts';

export type Gateways = Partial<Record<ProviderId, Gateway>>;
export type RequestStatus = 'creating' | 'abandoned' | GatewayStatus;

export interface PayRequestRow {
  id: string;
  market_id: number;
  stall_id: number;
  kind: PeriodKind;
  biz_date: string;
  amount_kes: number;
  provider: ProviderId;
  idem_key: string;
  public_token: string | null;
  collector_id: number | null;
  gateway_payment_id: string | null;
  status: RequestStatus;
  flags: string;
  result_desc: string;
  receipt: string | null;
  payment_id: number | null;
  exception_id: number | null;
  phone_masked: string | null;
  phone_hash: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  last_polled_at: number;
}

export interface PayRequestView {
  id: string;
  stallId: number;
  stallNo: string;
  kind: PeriodKind;
  provider: ProviderId;
  /** What the schedule says, and what the gateway was actually asked to charge. */
  amountKes: number;
  chargedKes: number;
  status: RequestStatus;
  phoneMasked: string | null;
  flags: string[];
  /** One sentence for a person: what is happening and what to do next. */
  message: string;
  /** Set once the fee is recorded: the receipt, with its signed code. */
  receipt: VerifyView | null;
  /** Money arrived but could not become a fee (the stall was already paid): an officer decides. */
  heldForReview: boolean;
  mpesaReceipt: string | null;
  expiresAt: number;
  needsPerson: boolean;
  isTest: boolean;
  retryAfterSeconds?: number;
}

/** How long after the gateway's deadline we keep asking, in case a late success moves it to review. */
export const LATE_WATCH_MS = 45_000;
const MIN_POLL_GAP_MS = 800;
/** A phone number is sent at most this many prompts in an hour, so the page cannot be used to pester someone. */
export const PROMPTS_PER_PHONE_PER_HOUR = 4;

const FAIL_COPY: Record<'failed' | 'cancelled' | 'timed_out' | 'abandoned', string> = {
  failed: 'M-Pesa did not complete this payment, so nothing was charged. You can try again.',
  cancelled: 'The prompt was cancelled on the phone, so nothing was charged. You can try again.',
  timed_out:
    'No answer came before the deadline, so nothing was recorded. If money left your M-Pesa, show the M-Pesa message to the collector and do not pay twice.',
  abandoned:
    'This prompt was cancelled here. If the trader still approves it on their phone, it will be held for a person, never applied twice.',
};

const chargeFor = (provider: ProviderId, amount: number): number =>
  provider === 'sandbox' ? SANDBOX_CHARGE_KES : amount;

function messageFor(r: PayRequestRow, flags: string[], held: boolean): string {
  switch (r.status) {
    case 'creating':
      return 'Sending the request. If this stays here, press Try again: you will not be charged twice.';
    case 'pending':
      return 'Check the phone for the M-Pesa prompt and enter the PIN. After you approve, we confirm it with M-Pesa. That can take up to 30 seconds, and nothing is marked paid until then.';
    case 'succeeded':
      if (r.provider === 'sandbox')
        return 'The KES 1 test payment succeeded. It is marked as a test and kept out of the fee total.';
      return held
        ? 'The payment was received, but this stall was already paid for that day, so no second fee was taken. An officer will refund it or hold it as credit.'
        : 'Paid. The fee has been recorded and a receipt issued.';
    case 'needs_review':
      return `A person needs to look at this. ${reviewAdvice(flags).why} Nothing has been recorded yet.`;
    default:
      return FAIL_COPY[r.status];
  }
}

function view(
  db: Db,
  r: PayRequestRow,
  extra: { retryAfterSeconds?: number } = {},
): PayRequestView {
  const flags = JSON.parse(r.flags) as string[];
  const stall = get<{ no: string }>(db, 'SELECT no FROM stalls WHERE id = ?', r.stall_id);
  const rec = r.payment_id
    ? get<{ id: number }>(
        db,
        'SELECT id FROM receipts WHERE payment_id = ? AND reissue_of IS NULL',
        r.payment_id,
      )
    : undefined;
  const held = r.exception_id !== null && r.status === 'succeeded';
  return {
    id: r.id,
    stallId: r.stall_id,
    stallNo: stall?.no ?? '',
    kind: r.kind,
    provider: r.provider,
    amountKes: r.amount_kes,
    chargedKes: chargeFor(r.provider, r.amount_kes),
    status: r.status,
    phoneMasked: r.phone_masked,
    flags,
    message:
      messageFor(r, flags, held) +
      (describeFlags(flags).length && r.status !== 'needs_review'
        ? ` ${describeFlags(flags).join(' ')}`
        : ''),
    receipt: rec ? receiptById(db, rec.id) : null,
    heldForReview: held,
    mpesaReceipt: r.receipt,
    expiresAt: r.expires_at,
    needsPerson: r.status === 'needs_review',
    isTest: r.provider === 'sandbox',
    ...extra,
  };
}

export const requestRow = (db: Db, id: string): PayRequestRow | undefined =>
  get<PayRequestRow>(db, 'SELECT * FROM payment_requests WHERE id = ?', id);

export interface CreateInput {
  stallId: number;
  kind: PeriodKind;
  /** A number typed by the person. Omit to use the one registered for the stall (collector only). */
  phone?: string;
  provider: ProviderId;
  scenario?: string;
  idempotencyKey: string;
  /** The person ticked "this sends a real prompt". Never stored. */
  sandboxAcknowledged?: boolean;
  /** `public` for a trader paying by themselves: a token is issued so only they can follow the payment. */
  source: 'collector' | 'public';
}

const sourceRefFor = (provider: ProviderId, gatewayId: string) => `gw:${provider}:${gatewayId}`;
const KIND_TAG: Record<PeriodKind, string> = { day: '', week: 'W', month: 'M' };

async function phoneFor(ctx: Ctx, stall: StallRow, typed: string | undefined): Promise<string> {
  if (typed !== undefined && typed.trim() !== '') {
    const p = normalisePhone(typed);
    if (!p) throw unprocessable('Enter a Safaricom number like 0712 345 678.', 'phone');
    return p;
  }
  if (ctx.actor.role !== 'collector' || !stall.traderId)
    throw unprocessable('Enter the phone number to send the prompt to.', 'phone');
  const enc = get<{ phone_enc: string }>(
    ctx.db,
    'SELECT phone_enc FROM traders WHERE id = ?',
    stall.traderId,
  )?.phone_enc;
  const plain = enc ? await decryptText(ctx.keys.phoneEnc, enc) : null;
  if (!plain)
    throw unprocessable('No phone number is registered for this stall. Type one.', 'phone');
  return plain;
}

function refuse(block: Block): Error {
  return block.code === 'already_paid'
    ? conflict(block.message, block.code)
    : unprocessable(block.message, undefined, block.code);
}

/**
 * Start a payment. The request row, with its idempotency key, is written and committed BEFORE the gateway is
 * called, so a reload, a double tap or a dropped connection can only ever retry the same payment, never create a
 * second one. The amount is the schedule's, never the caller's. A stall that is already paid for the day is refused
 * here, before any prompt is sent. Nothing is recorded as paid here: only `refresh` does that, and only when the
 * gateway itself says `succeeded`.
 */
export async function createPayRequest(
  ctx: Ctx,
  gateways: Gateways,
  allowScenarios: boolean,
  input: CreateInput,
): Promise<PayRequestView> {
  const gw = gateways[input.provider];
  if (!gw) throw unprocessable('That way of paying is not available here.', 'provider');
  const existingRow = get<PayRequestRow>(
    ctx.db,
    'SELECT * FROM payment_requests WHERE idem_key = ?',
    input.idempotencyKey,
  );
  let row: PayRequestRow;
  let phone: string;
  if (existingRow) {
    if (
      existingRow.stall_id !== input.stallId ||
      existingRow.kind !== input.kind ||
      existingRow.provider !== input.provider
    )
      throw conflict(
        'That idempotency key was already used for a different payment.',
        'idempotency_conflict',
      );
    row = existingRow;
    if (row.status !== 'creating') return view(ctx.db, row);
    phone = await phoneFor(ctx, getStall(ctx.db, row.stall_id), input.phone);
  } else {
    const stall = getStall(ctx.db, input.stallId);
    const market = getMarket(ctx.db, stall.marketId);
    phone = await phoneFor(ctx, stall, input.phone);
    if (input.provider === 'sandbox' && input.sandboxAcknowledged !== true)
      throw unprocessable(
        'Tick the box to confirm you understand this sends a real prompt.',
        'sandboxAcknowledged',
        'acknowledgement_required',
      );
    if (
      input.scenario !== undefined &&
      (!allowScenarios ||
        input.provider === 'sandbox' ||
        !(SCENARIOS as readonly string[]).includes(input.scenario))
    )
      throw unprocessable('That test outcome is not available.', 'scenario');
    const now = ctx.now();
    const bizDate = nairobiDate(now);
    const { plan, block } = planCharge(ctx.db, market, stall, input.kind, bizDate);
    if (block) throw refuse(block);
    if (input.provider === 'gateway' && plan.amountKes > MOCK_GATEWAY_CAP_KES)
      throw unprocessable(
        `The mock gateway accepts up to ${formatKes(MOCK_GATEWAY_CAP_KES)} a payment, and the ${PERIOD_LABEL[input.kind].toLowerCase()} is ${formatKes(plan.amountKes)}. Use the in-browser simulator, or pay by the day.`,
        'kind',
        'over_cap',
      );
    const phoneHash = await hmacHex(ctx.keys.phoneHash, phone);
    const recent = scalar<number>(
      ctx.db,
      'SELECT COUNT(*) FROM payment_requests WHERE phone_hash = ? AND created_at > ?',
      [phoneHash, now - 3_600_000],
      0,
    );
    if (recent >= PROMPTS_PER_PHONE_PER_HOUR)
      throw tooMany(
        'That number has been sent several prompts in the last hour. Try again later.',
        600,
      );
    const open = get(
      ctx.db,
      `SELECT id FROM payment_requests WHERE stall_id = ? AND status IN ('creating','pending')`,
      stall.id,
    );
    if (open)
      throw conflict(
        `A payment for stall ${stall.no} is already waiting for an answer. Wait for it to finish first.`,
        'request_in_flight',
      );
    const attempt =
      scalar<number>(
        ctx.db,
        'SELECT COUNT(*) FROM payment_requests WHERE stall_id = ? AND biz_date = ? AND kind = ?',
        [stall.id, bizDate, input.kind],
        0,
      ) + 1;
    const id = `${market.code}-${stall.no}-${bizDate.slice(5, 7)}${bizDate.slice(8, 10)}${KIND_TAG[input.kind]}${attempt > 1 ? `.${attempt}` : ''}`;
    tx(ctx.db, () => {
      insert(
        ctx.db,
        `INSERT INTO payment_requests (id, market_id, stall_id, kind, biz_date, amount_kes, provider, idem_key, public_token, collector_id, status, phone_masked, phone_hash, created_at, updated_at, expires_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        market.id,
        stall.id,
        input.kind,
        bizDate,
        plan.amountKes,
        input.provider,
        input.idempotencyKey,
        input.source === 'public' ? randomToken(18) : null,
        ctx.actor.role === 'collector' ? ctx.actor.id : null,
        'creating',
        maskPhone(phone),
        phoneHash,
        now,
        now,
        now + 150_000,
      );
      audit(ctx, 'pay.request', 'payment_request', id, {
        stall: stall.no,
        kind: input.kind,
        amount: plan.amountKes,
        provider: input.provider,
      });
    });
    row = requestRow(ctx.db, id) as PayRequestRow;
  }
  // The phone is held only in this call; it is sent to the gateway and not stored.
  return send(ctx, gw, row, phone, input.scenario);
}

async function send(
  ctx: Ctx,
  gw: Gateway,
  row: PayRequestRow,
  phone: string,
  scenario: string | undefined,
): Promise<PayRequestView> {
  try {
    const { payment } = await gw.createPayment(
      {
        amount: chargeFor(row.provider, row.amount_kes),
        phone,
        reference: row.id,
        description: 'Market fee',
        ...(scenario && row.provider !== 'sandbox' ? { scenario } : {}),
      },
      row.idem_key,
    );
    return apply(ctx, row, payment);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    // We do not know whether the payment exists. Keep the row as `creating`; a retry reuses the key.
    if (err.unknownOutcome) return view(ctx.db, requestRow(ctx.db, row.id) as PayRequestRow);
    run(
      ctx.db,
      `UPDATE payment_requests SET status = ?, result_desc = ?, updated_at = ? WHERE id = ?`,
      'failed',
      err.message.slice(0, 200),
      ctx.now(),
      row.id,
    );
    if (err.status === 429)
      throw tooMany(
        'The gateway is limiting requests right now. Nothing was charged. Wait a moment and try again.',
        err.retryAfterSeconds ?? 30,
      );
    if (err.code === 'amount_exceeds_key_cap')
      throw unprocessable(
        'That amount is over this gateway’s limit for the demo. Nothing was charged.',
        'kind',
        'over_cap',
      );
    if (err.code === 'phone_not_approved')
      throw unprocessable(
        'This gateway only accepts approved phone numbers. Nothing was charged.',
        'phone',
        'phone_not_approved',
      );
    throw unprocessable(
      `The gateway did not accept the request, so nothing was charged. ${err.message}`,
      err.field,
      'rejected',
    );
  }
}

/** Update our row from the gateway's payment and, only when the gateway says succeeded, record the fee. */
function apply(ctx: Ctx, row: PayRequestRow, p: GatewayPayment): PayRequestView {
  return tx(ctx.db, () => {
    const fresh = requestRow(ctx.db, row.id) as PayRequestRow;
    let status: RequestStatus =
      fresh.status === 'abandoned' && p.status === 'pending' ? 'abandoned' : p.status;
    let flags = [...p.flags];
    let paymentId = fresh.payment_id;
    let exceptionId = fresh.exception_id;
    const expected = chargeFor(fresh.provider, fresh.amount_kes);
    if (p.status === 'succeeded') {
      if (p.amount !== expected || p.reference !== fresh.id) {
        // The success does not describe this request. Never apply it; hand it to a person.
        status = 'needs_review';
        flags = [...flags, 'amount_mismatch'];
      } else if (paymentId === null && exceptionId === null) {
        const r = recordFee(ctx, {
          stallId: fresh.stall_id,
          kind: fresh.kind,
          channel: 'prompt',
          amountKes: expected,
          mode: 'taken',
          bizDate: fresh.biz_date,
          collectorId: fresh.collector_id,
          sourceRef: sourceRefFor(fresh.provider, p.id),
          mpesaReceipt: p.mpesa_receipt ?? null,
          payerMasked: p.phone_masked,
          isTest: fresh.provider === 'sandbox',
          note:
            fresh.provider === 'sandbox'
              ? 'Safaricom sandbox KES 1 test charge'
              : `Prompt ${fresh.id}`,
        });
        if (r.outcome === 'recorded') paymentId = r.paymentId;
        else exceptionId = r.exceptionId;
      }
    }
    run(
      ctx.db,
      `UPDATE payment_requests SET gateway_payment_id = ?, status = ?, flags = ?, result_desc = ?, receipt = ?, payment_id = ?, exception_id = ?, updated_at = ?, last_polled_at = ?, expires_at = ? WHERE id = ?`,
      p.id,
      status,
      JSON.stringify(flags),
      (p.result_desc ?? '').slice(0, 200),
      p.mpesa_receipt ?? null,
      paymentId,
      exceptionId,
      ctx.now(),
      ctx.now(),
      Date.parse(p.expires_at) || fresh.expires_at,
      fresh.id,
    );
    const ref = `gwx:${fresh.provider}:${p.id}`;
    if (
      status === 'needs_review' &&
      !get(ctx.db, 'SELECT id FROM exceptions WHERE source_ref = ?', ref)
    ) {
      const ex = insert(
        ctx.db,
        `INSERT INTO exceptions (kind, market_id, stall_id, source_ref, channel, mpesa_receipt, amount_kes, collector_id, period_kind, biz_date, phone_masked, details, raised_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        'gateway_review',
        fresh.market_id,
        fresh.stall_id,
        ref,
        'prompt',
        p.mpesa_receipt ?? null,
        expected,
        fresh.collector_id,
        fresh.kind,
        fresh.biz_date,
        fresh.phone_masked,
        `Prompt ${fresh.id}. ${describeFlags(flags).join(' ')}`,
        ctx.now(),
      );
      run(ctx.db, 'UPDATE payment_requests SET exception_id = ? WHERE id = ?', ex, fresh.id);
      audit(ctx, 'pay.needs_review', 'payment_request', fresh.id, { flags });
    }
    return view(ctx.db, requestRow(ctx.db, fresh.id) as PayRequestRow);
  });
}

/**
 * Ask the gateway where a payment stands. Safe to call as often as a poll loop likes: calls closer than a second
 * return the stored state, a settled payment is never asked about again, and a repeat of a success records
 * nothing twice. A cancelled or timed-out prompt is watched a little longer: a late success is held for a person.
 */
export async function refreshPayRequest(
  ctx: Ctx,
  gateways: Gateways,
  id: string,
): Promise<PayRequestView> {
  const row = requestRow(ctx.db, id);
  if (!row) throw notFound('We could not find that payment.');
  const watch =
    (row.status === 'timed_out' || row.status === 'abandoned') &&
    ctx.now() < row.expires_at + LATE_WATCH_MS;
  const settled =
    row.status === 'succeeded' || row.status === 'failed' || row.status === 'cancelled';
  if (
    settled ||
    ((row.status === 'timed_out' || row.status === 'abandoned') && !watch) ||
    row.status === 'needs_review' ||
    row.status === 'creating' ||
    !row.gateway_payment_id
  )
    return view(ctx.db, row);
  if (ctx.now() - row.last_polled_at < MIN_POLL_GAP_MS) return view(ctx.db, row);
  const gw = gateways[row.provider];
  if (!gw) return view(ctx.db, row);
  try {
    return apply(ctx, row, await gw.getPayment(row.gateway_payment_id));
  } catch (err) {
    if (err instanceof GatewayError) {
      run(ctx.db, 'UPDATE payment_requests SET last_polled_at = ? WHERE id = ?', ctx.now(), id);
      return view(
        ctx.db,
        requestRow(ctx.db, id) as PayRequestRow,
        err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds },
      );
    }
    throw err;
  }
}

/** A collector gives up waiting (a dead phone, a trader who would rather pay cash). The prompt is not undone: a later success is held for a person. */
export function abandonPayRequest(ctx: Ctx, id: string): PayRequestView {
  return tx(ctx.db, () => {
    const row = requestRow(ctx.db, id);
    if (!row) throw notFound('We could not find that payment.');
    if (row.status !== 'pending' && row.status !== 'creating')
      throw conflict('Only a prompt that is still waiting can be cancelled here.', 'not_waiting');
    run(
      ctx.db,
      `UPDATE payment_requests SET status = 'abandoned', updated_at = ? WHERE id = ?`,
      ctx.now(),
      id,
    );
    audit(ctx, 'pay.abandon', 'payment_request', id, {});
    return view(ctx.db, requestRow(ctx.db, id) as PayRequestRow);
  });
}

/** A stall's open and recent requests, newest first, so a reload can resume a payment in flight. */
export const listPayRequests = (ctx: Ctx, stallId: number): PayRequestView[] =>
  all<PayRequestRow>(
    ctx.db,
    'SELECT * FROM payment_requests WHERE stall_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10',
    stallId,
  ).map((r) => view(ctx.db, r));
