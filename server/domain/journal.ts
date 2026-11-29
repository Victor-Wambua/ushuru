import { ACCOUNT_NAME, type AccountId } from '../../shared/accounts.ts';
import { isPositiveKes } from '../../shared/money.ts';
import { all, insert, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import type { Ctx } from './context.ts';

export interface JournalLine {
  account: AccountId;
  side: 'D' | 'C';
  amount: number;
}

export interface JournalInput {
  kind: string;
  refType: string;
  refId: number;
  marketId: number;
  bizDate: string;
  collectorId?: number | null;
  channel?: 'prompt' | 'cash' | 'credit' | null;
  memo?: string;
  lines: JournalLine[];
}

/**
 * Post one balanced entry. Debits must equal credits, every amount is a positive whole shilling, and every account
 * exists. The database independently refuses UPDATE and DELETE on the journal and a side that exceeds the
 * entry's stated total.
 */
export function post(ctx: Ctx, input: JournalInput): number {
  if (input.lines.length < 2) throw new Error('A journal entry needs at least two lines');
  let debit = 0;
  let credit = 0;
  for (const l of input.lines) {
    if (!isPositiveKes(l.amount))
      throw new Error('Journal amounts must be positive whole shillings');
    if (!(l.account in ACCOUNT_NAME)) throw new Error(`Unknown account ${l.account}`);
    if (l.side === 'D') debit += l.amount;
    else credit += l.amount;
  }
  if (debit !== credit)
    throw new Error(`Unbalanced journal entry: debits ${debit}, credits ${credit}`);
  const entryId = insert(
    ctx.db,
    `INSERT INTO journal_entries (at, biz_date, market_id, collector_id, channel, kind, ref_type, ref_id, memo, total_kes, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ctx.now(),
    input.bizDate,
    input.marketId,
    input.collectorId ?? null,
    input.channel ?? null,
    input.kind,
    input.refType,
    input.refId,
    input.memo ?? '',
    debit,
    ctx.actor.id,
  );
  for (const l of input.lines) {
    insert(
      ctx.db,
      `INSERT INTO journal_lines (entry_id, account, side, amount_kes) VALUES (?,?,?,?)`,
      entryId,
      l.account,
      l.side,
      l.amount,
    );
  }
  return entryId;
}

export interface TrialBalanceRow {
  account: string;
  name: string;
  debit: number;
  credit: number;
}

export function trialBalance(db: Db): TrialBalanceRow[] {
  const rows = all<{ account: AccountId; d: number; c: number }>(
    db,
    `SELECT account,
            COALESCE(SUM(CASE WHEN side='D' THEN amount_kes END),0) AS d,
            COALESCE(SUM(CASE WHEN side='C' THEN amount_kes END),0) AS c
       FROM journal_lines GROUP BY account ORDER BY account`,
  );
  return rows.map((r) => ({
    account: r.account,
    name: ACCOUNT_NAME[r.account] ?? r.account,
    debit: r.d,
    credit: r.c,
  }));
}

/** Net balance of an account (debits minus credits). */
export const accountNet = (db: Db, account: AccountId): number =>
  scalar<number>(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = ?`,
    [account],
    0,
  );
