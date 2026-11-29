import {
  PERIOD_LABEL,
  STALL_TYPE_LABEL,
  type PeriodKind,
  type StallType,
} from '../../shared/fees.ts';
import { formatCode, macFromBytes, parseCode } from '../../shared/receiptCode.ts';
import { all, get, insert, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { safeEqual } from '../lib/crypto.ts';
import { hmacSha256Text } from '../lib/sha256.ts';
import type { Ctx } from './context.ts';
import type { Keys } from './keys.ts';

export interface ReceiptFields {
  series: string;
  no: number;
  paymentId: number;
  stallId: number;
  amountKes: number;
  kind: PeriodKind;
  startDate: string;
  endDate: string;
  isTest: boolean;
}

/** The signature on a receipt: forty bits of an HMAC over everything that makes the receipt what it is. */
export function receiptMac(keys: Keys, r: ReceiptFields): string {
  const message = [
    r.series,
    r.no,
    r.paymentId,
    r.stallId,
    r.amountKes,
    r.kind,
    r.startDate,
    r.endDate,
    r.isTest ? 1 : 0,
  ].join('|');
  return macFromBytes(hmacSha256Text(keys.receiptMac, message).slice(0, 5));
}

export interface IssueInput {
  paymentId: number;
  marketId: number;
  marketCode: string;
  stallId: number;
  kind: PeriodKind;
  startDate: string;
  endDate: string;
  amountKes: number;
  isTest: boolean;
  reissueOf?: number | null;
}

export interface Issued {
  id: number;
  series: string;
  no: number;
  code: string;
}

/** Issue the next receipt in the series. Gapless: the number is the highest so far plus one, and a trigger refuses anything else. */
export function issueReceipt(ctx: Ctx, i: IssueInput): Issued {
  const series = i.isTest ? `T-${i.marketCode}` : i.marketCode;
  const no = scalar<number>(
    ctx.db,
    'SELECT COALESCE(MAX(no),0) + 1 FROM receipts WHERE series = ?',
    [series],
    1,
  );
  const mac = receiptMac(ctx.keys, {
    series,
    no,
    paymentId: i.paymentId,
    stallId: i.stallId,
    amountKes: i.amountKes,
    kind: i.kind,
    startDate: i.startDate,
    endDate: i.endDate,
    isTest: i.isTest,
  });
  const id = insert(
    ctx.db,
    `INSERT INTO receipts (series, no, payment_id, market_id, stall_id, kind, start_date, end_date, amount_kes, mac, is_test, reissue_of, issued_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    series,
    no,
    i.paymentId,
    i.marketId,
    i.stallId,
    i.kind,
    i.startDate,
    i.endDate,
    i.amountKes,
    mac,
    i.isTest ? 1 : 0,
    i.reissueOf ?? null,
    ctx.now(),
  );
  return { id, series, no, code: formatCode(series, no, mac) };
}

export type ReceiptStatus = 'valid' | 'refunded' | 'moved' | 'sandbox_test';

interface ReceiptRow {
  id: number;
  series: string;
  no: number;
  payment_id: number;
  market_id: number;
  stall_id: number;
  kind: PeriodKind;
  start_date: string;
  end_date: string;
  amount_kes: number;
  mac: string;
  is_test: number;
  issued_at: number;
}

export function receiptStatus(db: Db, receiptId: number, isTest: boolean): ReceiptStatus {
  if (isTest) return 'sandbox_test';
  const kind = get<{ kind: string }>(
    db,
    `SELECT kind FROM adjustments WHERE receipt_id = ? AND kind IN ('refund','move_stall') ORDER BY id DESC`,
    receiptId,
  )?.kind;
  return kind === 'refund' ? 'refunded' : kind === 'move_stall' ? 'moved' : 'valid';
}

export interface VerifyView {
  valid: true;
  code: string;
  receiptNo: string;
  status: ReceiptStatus;
  market: string;
  marketCode: string;
  section: string;
  stallNo: string;
  stallType: string;
  kindLabel: string;
  kind: PeriodKind;
  coversFrom: string;
  coversTo: string;
  amountKes: number;
  channel: 'mpesa' | 'cash' | 'credit' | 'test';
  issuedAt: number;
  movedToReceiptNo: string | null;
  /** Set for a receipt that replaced one issued for the wrong stall. */
  correctsReceiptNo: string | null;
}
export type VerifyResult = VerifyView | { valid: false };

const SELECT_RECEIPT = `SELECT id, series, no, payment_id, market_id, stall_id, kind, start_date, end_date, amount_kes, mac, is_test, issued_at FROM receipts`;

/**
 * Check a code. The answer for a code that does not exist and for one with a wrong signature is the same, so
 * the page cannot be used to learn which receipt numbers exist. Nothing returned identifies a person: no name,
 * no phone number, no collector.
 */
export function verifyCode(db: Db, keys: Keys, input: string): VerifyResult {
  const parsed = parseCode(input);
  if (!parsed) return { valid: false };
  const row = get<ReceiptRow>(
    db,
    `${SELECT_RECEIPT} WHERE series = ? AND no = ?`,
    parsed.series,
    parsed.no,
  );
  if (!row) return { valid: false };
  const expected = receiptMac(keys, {
    series: row.series,
    no: row.no,
    paymentId: row.payment_id,
    stallId: row.stall_id,
    amountKes: row.amount_kes,
    kind: row.kind,
    startDate: row.start_date,
    endDate: row.end_date,
    isTest: row.is_test === 1,
  });
  if (!safeEqual(expected, parsed.mac) || !safeEqual(row.mac, parsed.mac)) return { valid: false };
  return viewOf(db, row);
}

function viewOf(db: Db, row: ReceiptRow): VerifyView {
  const info = get<{
    market: string;
    code: string;
    section: string;
    no: string;
    type: StallType;
    channel: string;
  }>(
    db,
    `SELECT m.name AS market, m.code, sec.name AS section, s.no, s.stall_type AS type, p.channel
       FROM receipts r JOIN markets m ON m.id = r.market_id JOIN stalls s ON s.id = r.stall_id
       JOIN sections sec ON sec.id = s.section_id JOIN payments p ON p.id = r.payment_id WHERE r.id = ?`,
    row.id,
  );
  const status = receiptStatus(db, row.id, row.is_test === 1);
  const movedTo =
    status === 'moved'
      ? get<{ series: string; no: number }>(
          db,
          `SELECT r.series, r.no FROM adjustments a JOIN receipts r ON r.id = a.new_receipt_id WHERE a.receipt_id = ? AND a.kind = 'move_stall'`,
          row.id,
        )
      : undefined;
  const corrects = get<{ series: string; no: number }>(
    db,
    `SELECT o.series, o.no FROM receipts r JOIN receipts o ON o.id = r.reissue_of WHERE r.id = ?`,
    row.id,
  );
  const fmt = (s: { series: string; no: number }) => `${s.series}-${String(s.no).padStart(6, '0')}`;
  return {
    valid: true,
    code: formatCode(row.series, row.no, row.mac),
    receiptNo: `${row.series}-${String(row.no).padStart(6, '0')}`,
    status,
    market: info?.market ?? '',
    marketCode: info?.code ?? '',
    section: info?.section ?? '',
    stallNo: info?.no ?? '',
    stallType: STALL_TYPE_LABEL[info?.type ?? 'mat'],
    kindLabel: PERIOD_LABEL[row.kind],
    kind: row.kind,
    coversFrom: row.start_date,
    coversTo: row.end_date,
    amountKes: row.amount_kes,
    channel:
      row.is_test === 1
        ? 'test'
        : info?.channel === 'cash'
          ? 'cash'
          : info?.channel === 'credit'
            ? 'credit'
            : 'mpesa',
    issuedAt: row.issued_at,
    movedToReceiptNo: movedTo ? fmt(movedTo) : null,
    correctsReceiptNo: corrects ? fmt(corrects) : null,
  };
}

/** A receipt by its id, for staff and for the person who has just paid. Includes the signed code. */
export function receiptById(db: Db, id: number): VerifyView | null {
  const row = get<ReceiptRow>(db, `${SELECT_RECEIPT} WHERE id = ?`, id);
  return row ? viewOf(db, row) : null;
}

export const receiptsOfPayment = (db: Db, paymentId: number): number[] =>
  all<{ id: number }>(
    db,
    'SELECT id FROM receipts WHERE payment_id = ? ORDER BY id',
    paymentId,
  ).map((r) => r.id);
