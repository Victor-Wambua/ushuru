import { isKes } from '../../shared/money.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { post, type JournalLine } from './journal.ts';
import { assertMarket } from './scope.ts';

export interface CashRow {
  marketId: number;
  collectorId: number;
  collectorName: string;
  forDate: string;
  collectedKes: number;
  accountedKes: number;
  outstandingKes: number;
}

export interface CashAwaiting {
  totalKes: number;
  oldestDate: string | null;
  rows: CashRow[];
}

/** Cash a collector has taken, day by day, less what has already been banked or written up as a variance. */
export function cashRows(db: Db, marketId: number): CashRow[] {
  const collected = all<{ collector_id: number; name: string; d: string; collected: number }>(
    db,
    `SELECT e.collector_id, u.name, e.biz_date AS d, SUM(l.amount_kes) AS collected
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN users u ON u.id = e.collector_id
      WHERE e.market_id = ? AND l.account = '1100' AND l.side = 'D' AND e.collector_id IS NOT NULL
      GROUP BY e.collector_id, e.biz_date ORDER BY e.biz_date, u.name`,
    marketId,
  );
  const accounted = new Map(
    all<{ collector_id: number; for_date: string; expected: number }>(
      db,
      `SELECT collector_id, for_date, SUM(expected_kes) AS expected FROM cash_banking WHERE market_id = ? GROUP BY collector_id, for_date`,
      marketId,
    ).map((r) => [`${r.collector_id}|${r.for_date}`, r.expected]),
  );
  return collected.map((c) => {
    const a = accounted.get(`${c.collector_id}|${c.d}`) ?? 0;
    return {
      marketId,
      collectorId: c.collector_id,
      collectorName: c.name,
      forDate: c.d,
      collectedKes: c.collected,
      accountedKes: a,
      outstandingKes: c.collected - a,
    };
  });
}

export function cashAwaiting(db: Db, marketId: number): CashAwaiting {
  const rows = cashRows(db, marketId).filter((r) => r.outstandingKes > 0);
  return {
    totalKes: rows.reduce((a, r) => a + r.outstandingKes, 0),
    oldestDate: rows[0]?.forDate ?? null,
    rows,
  };
}

export interface BankingRow {
  id: number;
  collectorId: number;
  collectorName: string;
  forDate: string;
  expectedKes: number;
  bankedKes: number;
  varianceKes: number;
  slipRef: string;
  reason: string;
  recordedAt: number;
  recordedBy: string | null;
}

export function listBanking(db: Db, marketId: number, limit = 40): BankingRow[] {
  return all<BankingRow>(
    db,
    `SELECT b.id, b.collector_id AS collectorId, u.name AS collectorName, b.for_date AS forDate, b.expected_kes AS expectedKes,
            b.banked_kes AS bankedKes, b.variance_kes AS varianceKes, b.slip_ref AS slipRef, b.reason, b.recorded_at AS recordedAt,
            r.name AS recordedBy
       FROM cash_banking b JOIN users u ON u.id = b.collector_id LEFT JOIN users r ON r.id = b.recorded_by
      WHERE b.market_id = ? ORDER BY b.recorded_at DESC, b.id DESC LIMIT ?`,
    marketId,
    limit,
  );
}

export interface VarianceRow {
  id: number;
  collectorName: string;
  forDate: string;
  kind: 'shortage' | 'overage';
  amountKes: number;
  reason: string;
  slipRef: string;
}

export const listVariances = (db: Db, marketId: number, from: string, to: string): VarianceRow[] =>
  all<VarianceRow>(
    db,
    `SELECT v.id, u.name AS collectorName, v.for_date AS forDate, v.kind, v.amount_kes AS amountKes, v.reason, b.slip_ref AS slipRef
       FROM variances v JOIN users u ON u.id = v.collector_id JOIN cash_banking b ON b.id = v.banking_id
      WHERE v.market_id = ? AND v.for_date BETWEEN ? AND ? ORDER BY v.for_date DESC, v.id DESC`,
    marketId,
    from,
    to,
  );

export interface BankingInput {
  marketId: number;
  collectorId: number;
  forDate: string;
  bankedKes: number;
  slipRef: string;
  reason: string;
}

/**
 * Record what a collector banked for a day's cash against a bank slip. The expected amount is what the journal says
 * the collector took and has not yet accounted for; the banked amount is what the slip says. A difference is
 * written as a variance with a reason, and the books balance either way: banked plus a shortage, or minus an
 * overage, equals what was collected. Nothing is edited later.
 */
export function recordBanking(ctx: Ctx, input: BankingInput): BankingRow {
  assertMarket(ctx, input.marketId);
  return tx(ctx.db, () => {
    const user = get<{ id: number; role: string }>(
      ctx.db,
      'SELECT id, role FROM users WHERE id = ?',
      input.collectorId,
    );
    if (!user || user.role !== 'collector') throw notFound('We could not find that collector.');
    const today = nairobiDate(ctx.now());
    if (input.forDate > today)
      throw unprocessable('Cash cannot be banked for a day that has not happened.', 'forDate');
    if (!isKes(input.bankedKes))
      throw unprocessable('Enter the banked amount in whole shillings.', 'bankedKes');
    const slip = input.slipRef.trim();
    if (!/^[A-Za-z0-9._-]{3,30}$/.test(slip))
      throw unprocessable(
        'Use the bank slip reference: 3 to 30 letters, digits, dots or dashes.',
        'slipRef',
      );
    const row = cashRows(ctx.db, input.marketId).find(
      (r) => r.collectorId === input.collectorId && r.forDate === input.forDate,
    );
    if (!row || row.outstandingKes <= 0)
      throw conflict(
        'There is no cash left to bank for that collector and day.',
        'nothing_to_bank',
      );
    if (get(ctx.db, 'SELECT id FROM cash_banking WHERE slip_ref = ?', slip))
      throw conflict('That bank slip reference has already been recorded.', 'duplicate_slip');
    const expected = row.outstandingKes;
    const variance = expected - input.bankedKes;
    const reason = input.reason.trim();
    if (variance !== 0 && reason.length < 3)
      throw unprocessable(
        `The slip is ${variance > 0 ? 'short' : 'over'} by KES ${Math.abs(variance).toLocaleString('en-KE')}. Write the reason (at least 3 characters).`,
        'reason',
        'reason_required',
      );
    if (reason.length > 300) throw unprocessable('Keep the reason under 300 characters.', 'reason');
    const id = insert(
      ctx.db,
      `INSERT INTO cash_banking (market_id, collector_id, for_date, expected_kes, banked_kes, variance_kes, slip_ref, reason, recorded_by, recorded_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      input.marketId,
      input.collectorId,
      input.forDate,
      expected,
      input.bankedKes,
      variance,
      slip,
      reason,
      ctx.actor.id,
      ctx.now(),
    );
    if (variance !== 0)
      insert(
        ctx.db,
        `INSERT INTO variances (banking_id, market_id, collector_id, for_date, kind, amount_kes, reason, at) VALUES (?,?,?,?,?,?,?,?)`,
        id,
        input.marketId,
        input.collectorId,
        input.forDate,
        variance > 0 ? 'shortage' : 'overage',
        Math.abs(variance),
        reason,
        ctx.now(),
      );
    const lines: JournalLine[] = [{ account: '1100', side: 'C', amount: expected }];
    if (input.bankedKes > 0) lines.push({ account: '1200', side: 'D', amount: input.bankedKes });
    if (variance > 0) lines.push({ account: '5200', side: 'D', amount: variance });
    if (variance < 0) lines.push({ account: '5200', side: 'C', amount: -variance });
    post(ctx, {
      kind: 'banking',
      refType: 'cash_banking',
      refId: id,
      marketId: input.marketId,
      bizDate: today,
      collectorId: input.collectorId,
      memo: `Slip ${slip}`,
      lines,
    });
    audit(ctx, 'banking.record', 'cash_banking', id, {
      collector: input.collectorId,
      forDate: input.forDate,
      expected,
      banked: input.bankedKes,
      variance,
    });
    return listBanking(ctx.db, input.marketId, 1)[0] as BankingRow;
  });
}

/** What a collector still has to bank: their own rows only. */
export const myCash = (ctx: Ctx, marketId: number): CashRow[] =>
  cashRows(ctx.db, marketId).filter((r) => r.collectorId === ctx.actor.id);
