import { all, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { cashAwaiting } from './banking.ts';

export interface BookCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface BooksReport {
  ok: boolean;
  checks: BookCheck[];
}

const n = (db: Db, sql: string): number => scalar<number>(db, sql, [], 0);

/**
 * Re-checks the books from the rows themselves, independently of the code that wrote them. A reviewer or an
 * auditor can run this at any time; the tests run it after every scenario.
 */
export function verifyBooks(db: Db): BooksReport {
  const checks: BookCheck[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) =>
    checks.push({ id, label, ok, detail });

  const unbalanced = n(
    db,
    `SELECT COUNT(*) FROM journal_entries e WHERE
       (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'D') <> e.total_kes OR
       (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'C') <> e.total_kes`,
  );
  add(
    'journal_balanced',
    'Every journal entry balances',
    unbalanced === 0,
    `${unbalanced} entries out of balance`,
  );

  const gaps = all<{ series: string; max: number; n: number }>(
    db,
    'SELECT series, MAX(no) AS max, COUNT(*) AS n FROM receipts GROUP BY series',
  ).filter((r) => r.max !== r.n);
  add(
    'receipts_gapless',
    'Receipt numbers are gapless in every series',
    gaps.length === 0,
    gaps.length ? `gaps in ${gaps.map((g) => g.series).join(', ')}` : 'no gaps',
  );

  const dup = n(
    db,
    `SELECT COUNT(*) FROM (SELECT stall_id, date FROM coverage WHERE released_at IS NULL GROUP BY stall_id, date HAVING COUNT(*) > 1)`,
  );
  add(
    'one_fee_per_day',
    'No stall is covered twice for one day',
    dup === 0,
    `${dup} stall-days covered twice`,
  );

  const orphan = n(
    db,
    `SELECT COUNT(*) FROM coverage c WHERE NOT EXISTS (SELECT 1 FROM receipts r WHERE r.id = c.receipt_id AND r.stall_id = c.stall_id AND r.is_test = 0)`,
  );
  add(
    'coverage_has_receipt',
    'Every covered day has a real receipt for that stall',
    orphan === 0,
    `${orphan} covered days without a matching receipt`,
  );

  const noReceipt = n(
    db,
    `SELECT COUNT(*) FROM payments p WHERE NOT EXISTS (SELECT 1 FROM receipts r WHERE r.payment_id = p.id AND r.reissue_of IS NULL)`,
  );
  add(
    'payment_has_receipt',
    'Every recorded payment has a receipt',
    noReceipt === 0,
    `${noReceipt} payments without a receipt`,
  );

  const revenue = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '4100' AND side = 'C'`,
  );
  const payments = n(db, `SELECT COALESCE(SUM(amount_kes),0) FROM payments WHERE is_test = 0`);
  add(
    'collected_is_journal',
    'Collected fees in the journal equal the payments recorded',
    revenue === payments,
    `journal KES ${revenue}, payments KES ${payments}`,
  );

  const testTouch = n(
    db,
    `SELECT COUNT(*) FROM coverage c JOIN payments p ON p.id = c.payment_id WHERE p.is_test = 1`,
  );
  add(
    'tests_not_revenue',
    'No sandbox test payment covers a stall or counts as revenue',
    testTouch === 0,
    `${testTouch} test payments in coverage`,
  );

  const cashBook = n(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side = 'D' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = '1100'`,
  );
  let awaiting = 0;
  for (const m of all<{ id: number }>(db, 'SELECT id FROM markets'))
    awaiting += cashAwaiting(db, m.id).totalKes;
  add(
    'cash_balance',
    'Cash held by collectors equals cash taken less cash banked',
    cashBook === awaiting,
    `books KES ${cashBook}, still to bank KES ${awaiting}`,
  );

  const banking = n(
    db,
    `SELECT COUNT(*) FROM cash_banking WHERE banked_kes + variance_kes <> expected_kes`,
  );
  add(
    'banking_balances',
    'Cash banked plus the variance equals the cash collected, for every slip',
    banking === 0,
    `${banking} slips do not add up`,
  );

  const variances = n(
    db,
    `SELECT COUNT(*) FROM cash_banking b WHERE (b.variance_kes <> 0) <> EXISTS (SELECT 1 FROM variances v WHERE v.banking_id = b.id AND v.amount_kes = ABS(b.variance_kes))`,
  );
  add(
    'variances_recorded',
    'Every difference between expected and banked has a variance with a reason',
    variances === 0,
    `${variances} slips without a matching variance`,
  );

  const held = n(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side = 'C' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = '2100'`,
  );
  const openHeld = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM exceptions WHERE held = 1 AND status = 'open'`,
  );
  const credit = n(db, `SELECT COALESCE(SUM(amount_kes),0) FROM credits`);
  add(
    'held_balance',
    'Money held for decision equals open items plus credit',
    held === openHeld + credit,
    `held KES ${held}, open KES ${openHeld}, credit KES ${credit}`,
  );

  return { ok: checks.every((c) => c.ok), checks };
}
