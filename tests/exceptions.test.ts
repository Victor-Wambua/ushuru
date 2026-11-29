import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { creditBalance, recordFee } from '../server/domain/charge.ts';
import { PUBLIC_ACTOR } from '../server/domain/context.ts';
import {
  flagStall,
  listExceptions,
  raiseDispute,
  resolveException,
} from '../server/domain/exceptions.ts';
import { verifyCode } from '../server/domain/receipts.ts';
import { addWaiver } from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

const pay = (w: World, stall: string, over: Partial<Parameters<typeof recordFee>[1]> = {}) => {
  const r = recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c1,
    ...over,
  });
  if (r.outcome !== 'recorded') throw new Error('not recorded');
  return r;
};
const hold = (w: World, stall: string) => {
  pay(w, stall);
  const r = recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'taken',
    collectorId: w.users.c1,
  });
  if (r.outcome !== 'held') throw new Error('not held');
  return r.exceptionId;
};
const books = (w: World) =>
  assert.deepEqual(
    verifyBooks(w.db).checks.filter((c) => !c.ok),
    [],
  );
const rejects = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => e instanceof HttpError && e.code === code, code);
const asPublic = (w: World) => ({ ...w.collector, actor: PUBLIC_ACTOR });

test('an overpayment is refunded by an officer with a note: it leaves the held balance, and it cannot be decided twice', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  rejects(
    () => resolveException(w.officer, id, { resolution: 'refund', note: '' }),
    'unprocessable',
  );
  assert.equal(
    resolveException(w.officer, id, {
      resolution: 'refund',
      note: 'Returned the cash to the trader',
    }).status,
    'resolved',
  );
  assert.equal(
    scalar(w.db, "SELECT COUNT(*) FROM adjustments WHERE kind = 'refund_held'", [], 0),
    1,
  );
  rejects(
    () => resolveException(w.officer, id, { resolution: 'refund', note: 'again please' }),
    'already_decided',
  );
  assert.equal(
    scalar(
      w.db,
      "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '1200' AND side = 'C'",
      [],
      0,
    ),
    50,
    'a cash refund is paid from the bank',
  );
  books(w);
});

test('only a revenue officer decides money; a supervisor or collector is refused on the server', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  for (const who of [w.supervisor, w.collector, w.auditor])
    rejects(
      () => resolveException(who, id, { resolution: 'refund', note: 'attempt' }),
      'forbidden',
    );
  assert.equal(listExceptions(w.officer)[0]?.status, 'open');
});

test('an officer of another market cannot touch this market’s items', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  const other = w.as({ ...w.actors.off, marketIds: [w.market2Id] });
  rejects(
    () => resolveException(other, id, { resolution: 'refund', note: 'not mine' }),
    'forbidden',
  );
  assert.equal(listExceptions(other).length, 0);
});

test('keeping an overpayment as credit lets the stall pay its next fee without a prompt, and uses the credit up', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  resolveException(w.officer, id, {
    resolution: 'credit',
    note: 'Trader asked to keep it for tomorrow',
  });
  assert.equal(creditBalance(w.db, w.stalls['A1'] as number), 50);
  w.clock.set('2026-03-03');
  assert.equal(pay(w, 'A1', { channel: 'credit' }).amountKes, 50);
  assert.equal(creditBalance(w.db, w.stalls['A1'] as number), 0);
  assert.equal(
    scalar(w.db, "SELECT COUNT(*) FROM journal_entries WHERE kind = 'fee_credit'", [], 0),
    1,
  );
  books(w);
});

test('a market waived after some stalls paid: unpaid stalls owe nothing, each payment becomes an item to refund, and the refund frees the stall', async () => {
  const w = await makeWorld();
  const paid = pay(w, 'A1');
  const { paidBefore } = addWaiver(w.officer, {
    marketId: w.marketId,
    sectionId: null,
    date: '2026-03-02',
    reason: 'Market closed by rain at noon',
  });
  assert.equal(paidBefore, 1);
  const item = listExceptions(w.officer)[0];
  assert.equal(item?.kind, 'waiver_paid');
  assert.equal(item?.receiptNo, paid.receiptNo);
  resolveException(w.officer, item?.id as number, {
    resolution: 'refund',
    note: 'Refund because the market closed',
  });
  const v = verifyCode(w.db, w.keys, paid.code);
  assert.ok(v.valid && v.status === 'refunded');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage WHERE released_at IS NULL', [], 0), 0);
  assert.equal(
    scalar(
      w.db,
      "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '5100'",
      [],
      0,
    ),
    50,
  );
  books(w);
});

test('a waiver for one section leaves the other sections charging', async () => {
  const w = await makeWorld();
  const sectionA = get<{ id: number }>(
    w.db,
    "SELECT id FROM sections WHERE market_id = ? AND code = 'A'",
    w.marketId,
  )?.id as number;
  addWaiver(w.officer, {
    marketId: w.marketId,
    sectionId: sectionA,
    date: '2026-03-02',
    reason: 'Flooding in section A',
  });
  rejects(() => pay(w, 'A1'), 'market_waived');
  assert.equal(pay(w, 'B1').amountKes, 100);
});

test('a waiver cannot be added for a day that has passed or been closed', async () => {
  const w = await makeWorld();
  rejects(
    () =>
      addWaiver(w.officer, {
        marketId: w.marketId,
        sectionId: null,
        date: '2026-03-01',
        reason: 'too late',
      }),
    'unprocessable',
  );
});

test('a payment for the wrong stall is moved: the money stays, the old receipt says moved, a new one is issued, and both verify', async () => {
  const w = await makeWorld();
  const first = pay(w, 'A1');
  const id = raiseDispute(asPublic(w), first.receiptId, 'I paid for A2 but the receipt says A1');
  rejects(() => raiseDispute(asPublic(w), first.receiptId, 'second report'), 'already_reported');
  rejects(
    () =>
      resolveException(w.officer, id, {
        resolution: 'move_stall',
        note: 'Wrong stall entered',
        targetStall: '',
      }),
    'unprocessable',
  );
  rejects(
    () =>
      resolveException(w.officer, id, {
        resolution: 'move_stall',
        note: 'Wrong stall entered',
        targetStall: 'A1',
      }),
    'unprocessable',
  );
  rejects(
    () =>
      resolveException(w.officer, id, {
        resolution: 'move_stall',
        note: 'Wrong stall entered',
        targetStall: 'Z9',
      }),
    'unprocessable',
  );
  resolveException(w.officer, id, {
    resolution: 'move_stall',
    note: 'Wrong stall entered',
    targetStall: 'A2',
  });
  const old = verifyCode(w.db, w.keys, first.code);
  assert.ok(old.valid && old.status === 'moved' && old.movedToReceiptNo === 'SKU-000002');
  const fresh = get<{ series: string; no: number; mac: string }>(
    w.db,
    'SELECT series, no, mac FROM receipts WHERE no = 2',
  );
  const v = verifyCode(
    w.db,
    w.keys,
    `${fresh?.series}-${String(fresh?.no).padStart(6, '0')}-${fresh?.mac}`,
  );
  assert.ok(
    v.valid && v.status === 'valid' && v.stallNo === 'A2' && v.correctsReceiptNo === 'SKU-000001',
  );
  assert.equal(
    scalar(
      w.db,
      'SELECT COUNT(*) FROM coverage WHERE stall_id = ? AND released_at IS NULL',
      [w.stalls['A1'] as number],
      0,
    ),
    0,
  );
  assert.equal(
    scalar(
      w.db,
      'SELECT COUNT(*) FROM coverage WHERE stall_id = ? AND released_at IS NULL',
      [w.stalls['A2'] as number],
      0,
    ),
    1,
  );
  assert.equal(
    scalar(
      w.db,
      "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '4100'",
      [],
      0,
    ),
    50,
    'no money moved',
  );
  assert.equal(
    pay(w, 'A1').amountKes,
    50,
    'the right stall can now be charged for the day it really owes',
  );
  books(w);
});

test('a receipt cannot be moved onto a stall that is already paid for those days', async () => {
  const w = await makeWorld();
  const a = pay(w, 'A1');
  pay(w, 'A2');
  const id = raiseDispute(w.supervisor, a.receiptId, 'Paid for the wrong stall');
  rejects(
    () =>
      resolveException(w.officer, id, {
        resolution: 'move_stall',
        note: 'Trying to move it',
        targetStall: 'A2',
      }),
    'already_paid',
  );
  assert.equal(
    listExceptions(w.officer).find((e) => e.id === id)?.status,
    'open',
    'the failed attempt left it open',
  );
});

test('a dispute is refunded, or closed with no change, and a sandbox receipt cannot be disputed', async () => {
  const w = await makeWorld();
  const a = pay(w, 'A1');
  const d = raiseDispute(w.supervisor, a.receiptId, 'Trader says they were charged twice');
  resolveException(w.officer, d, {
    resolution: 'no_change',
    note: 'Checked: only one receipt exists for the day',
  });
  assert.equal(listExceptions(w.officer, 'closed')[0]?.status, 'dismissed');
  const t = recordFee(w.collector, {
    stallId: w.stalls['A2'] as number,
    kind: 'day',
    channel: 'prompt',
    mode: 'taken',
    amountKes: 1,
    isTest: true,
    sourceRef: ref(),
    mpesaReceipt: 'SBXT',
  });
  rejects(
    () => raiseDispute(w.supervisor, (t as { receiptId: number }).receiptId, 'it was a test'),
    'test_receipt',
  );
  rejects(() => raiseDispute(w.supervisor, a.receiptId, 'x'), 'unprocessable');
});

test('a collector flags a stall, a supervisor marks it inactive, and it then expects and takes nothing', async () => {
  const w = await makeWorld();
  const id = flagStall(w.collector, w.stalls['A2'] as number, 'Shut for two weeks');
  rejects(() => flagStall(w.collector, w.stalls['A2'] as number, 'Still shut'), 'already_flagged');
  rejects(
    () => resolveException(w.collector, id, { resolution: 'inactive', note: 'I decide' }),
    'forbidden',
  );
  resolveException(w.supervisor, id, { resolution: 'inactive', note: 'Confirmed on a visit' });
  rejects(() => pay(w, 'A2'), 'stall_inactive');
});

test('every resolution writes an audit row naming who decided what', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  resolveException(w.officer, id, { resolution: 'refund', note: 'Refund note' });
  const a = all<{ actor_name: string; actor_role: string; action: string }>(
    w.db,
    "SELECT actor_name, actor_role, action FROM audit_log WHERE action = 'exception.resolve'",
  ).map((r) => ({ ...r }));
  assert.deepEqual(a, [
    { actor_name: 'Officer', actor_role: 'officer', action: 'exception.resolve' },
  ]);
});

test('a decision that does not belong to the kind of item is refused', async () => {
  const w = await makeWorld();
  const id = hold(w, 'A1');
  rejects(
    () =>
      resolveException(w.officer, id, {
        resolution: 'move_stall',
        note: 'wrong tool',
        targetStall: 'A2',
      }),
    'unprocessable',
  );
});
