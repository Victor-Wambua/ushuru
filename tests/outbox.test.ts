import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Outbox,
  type OutboxEntry,
  type SendResult,
  type StorageLike,
} from '../web/src/lib/outbox.ts';

const memory = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const entry = (n: number): Omit<OutboxEntry, 'state'> => ({
  key: `key-${n}`,
  stallId: n,
  stallNo: `A${n}`,
  kind: 'day',
  amountKes: 50,
  collectedAt: 1000 + n,
});

test('entries are kept in the order made, survive a reload, and a double tap adds one', () => {
  const store = memory();
  const a = new Outbox(store, 'q');
  assert.equal(a.add(entry(1)), true);
  assert.equal(a.add(entry(1)), false, 'same key');
  assert.equal(a.add({ ...entry(1), key: 'other' }), false, 'same stall and kind already queued');
  a.add(entry(2));
  assert.deepEqual(
    new Outbox(store, 'q').queued().map((e) => e.stallNo),
    ['A1', 'A2'],
  );
});

test('flush sends in order with the same keys and times, and clears what was recorded or held', async () => {
  const o = new Outbox(memory(), 'q');
  for (const n of [1, 2, 3]) o.add(entry(n));
  const seen: string[] = [];
  const r = await o.flush(async (e) => {
    seen.push(`${e.key}@${e.collectedAt}`);
    return e.stallId === 2 ? { kind: 'held' } : { kind: 'recorded' };
  });
  assert.deepEqual(seen, ['key-1@1001', 'key-2@1002', 'key-3@1003']);
  assert.deepEqual(r, { recorded: 2, held: 1, failed: 0, stopped: false });
  assert.equal(o.list().length, 0);
});

test('no signal: sending stops at the first failure, nothing is lost, and the next flush resumes', async () => {
  const o = new Outbox(memory(), 'q');
  for (const n of [1, 2, 3]) o.add(entry(n));
  let up = false;
  const send = async (e: OutboxEntry): Promise<SendResult> =>
    up || e.stallId === 1 ? { kind: 'recorded' } : { kind: 'offline' };
  assert.deepEqual(await o.flush(send), { recorded: 1, held: 0, failed: 0, stopped: true });
  assert.deepEqual(
    o.queued().map((e) => e.key),
    ['key-2', 'key-3'],
  );
  up = true;
  assert.deepEqual(await o.flush(send), { recorded: 2, held: 0, failed: 0, stopped: false });
  assert.equal(o.list().length, 0);
});

test('a thrown error counts as no signal', async () => {
  const o = new Outbox(memory(), 'q');
  o.add(entry(1));
  const r = await o.flush(async () => {
    throw new Error('network');
  });
  assert.equal(r.stopped, true);
  assert.equal(o.queued().length, 1);
});

test('an entry the server refuses is kept as not accepted, with the reason, and can be dismissed', async () => {
  const o = new Outbox(memory(), 'q');
  o.add(entry(1));
  o.add(entry(2));
  const r = await o.flush(async (e) =>
    e.stallId === 1 ? { kind: 'refused', message: 'Too old' } : { kind: 'recorded' },
  );
  assert.deepEqual(r, { recorded: 1, held: 0, failed: 1, stopped: false });
  assert.deepEqual(
    o.failed().map((e) => [e.key, e.message]),
    [['key-1', 'Too old']],
  );
  assert.equal(o.queued().length, 0, 'a failed entry is not sent again on its own');
  o.dismiss('key-1');
  assert.equal(o.list().length, 0);
});

test('two flushes at once send each entry once', async () => {
  const o = new Outbox(memory(), 'q');
  for (const n of [1, 2]) o.add(entry(n));
  let calls = 0;
  const send = async (): Promise<SendResult> => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 5));
    return { kind: 'recorded' };
  };
  const [a, b] = await Promise.all([o.flush(send), o.flush(send)]);
  assert.equal(calls, 2);
  assert.equal(a, b);
});

test('corrupt or blocked storage does not break the page', () => {
  const bad: StorageLike = {
    getItem: () => '{not json',
    setItem: () => {
      throw new Error('full');
    },
  };
  const o = new Outbox(bad, 'q');
  assert.deepEqual(o.list(), []);
  assert.doesNotThrow(() => o.add(entry(1)));
});
