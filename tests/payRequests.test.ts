import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { recordFee } from '../server/domain/charge.ts';
import { listExceptions } from '../server/domain/exceptions.ts';
import {
  abandonPayRequest,
  createPayRequest,
  listPayRequests,
  refreshPayRequest,
  PROMPTS_PER_PHONE_PER_HOUR,
  type Gateways,
} from '../server/domain/payRequests.ts';
import { GatewayError, type Gateway } from '../server/gateway/client.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { HttpError } from '../server/lib/errors.ts';
import { makeWorld, ref, type World } from './helpers.ts';

function setup(w: World) {
  const sim = createSimulator({ now: w.clock.now });
  const gateways: Gateways = { simulator: sim };
  let n = 0;
  const create = (
    stall: string,
    over: Partial<Parameters<typeof createPayRequest>[3]> = {},
    ctx = w.collector,
  ) =>
    createPayRequest(ctx, gateways, true, {
      stallId: w.stalls[stall] as number,
      kind: 'day',
      phone: '0712 345 678',
      provider: 'simulator',
      idempotencyKey: `key-${(n += 1)}-${stall}-padding`,
      source: 'collector',
      ...over,
    });
  const poll = async (id: string, after = 5_000) => {
    w.clock.advance(after);
    return refreshPayRequest(w.collector, gateways, id);
  };
  return { sim, gateways, create, poll };
}
const books = (w: World) =>
  assert.deepEqual(
    verifyBooks(w.db).checks.filter((c) => !c.ok),
    [],
  );
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof HttpError ? e.code : 'other';
  }
  return 'none';
};
const cashFor = (w: World, stall: string) =>
  recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind: 'day',
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c1,
  });

test('a prompt: the amount is the schedule, it is "confirming" until the gateway says succeeded, then a receipt is issued', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const started = await create('A3');
  assert.equal(started.status, 'pending');
  assert.equal(started.amountKes, 100);
  assert.equal(started.id, 'SKU-A3-0302', 'the reference is a stall-day id, never a name');
  assert.equal(started.receipt, null, 'nothing is recorded while confirming');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
  const done = await poll(started.id);
  assert.equal(done.status, 'succeeded');
  assert.ok(done.receipt && done.receipt.status === 'valid');
  assert.equal(done.receipt.amountKes, 100);
  assert.equal(done.receipt.channel, 'mpesa');
  assert.equal(
    scalar(w.db, "SELECT COUNT(*) FROM journal_lines WHERE account = '1110' AND side = 'D'", [], 0),
    1,
  );
  books(w);
});

test('a double tap: the same idempotency key creates one request and one gateway payment', async () => {
  const w = await makeWorld();
  const { create, sim } = setup(w);
  const a = await create('A3', { idempotencyKey: 'same-key-double-tap' });
  const b = await create('A3', { idempotencyKey: 'same-key-double-tap' });
  assert.equal(a.id, b.id);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payment_requests', [], 0), 1);
  assert.equal(sim.state().payments.length, 1);
  assert.equal(
    await code(create('A4', { idempotencyKey: 'same-key-double-tap' })),
    'idempotency_conflict',
  );
});

test('two collectors on one stall: the second is refused while the first prompt is waiting', async () => {
  const w = await makeWorld();
  const { create } = setup(w);
  await create('A3');
  assert.equal(await code(create('A3', {}, w.as(w.actors.c2))), 'request_in_flight');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payment_requests', [], 0), 1);
});

test('double-charge protection: a stall already paid is refused before any prompt is sent', async () => {
  const w = await makeWorld();
  const { create, sim } = setup(w);
  cashFor(w, 'A3');
  assert.equal(await code(create('A3')), 'already_paid');
  assert.equal(sim.state().payments.length, 0, 'the gateway was never asked');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payment_requests', [], 0), 0);
});

test('a cash entry for a stall that has just been paid by prompt is refused', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3');
  await poll(r.id);
  assert.equal(await code(Promise.resolve().then(() => cashFor(w, 'A3'))), 'already_paid');
});

test('a payment that arrives anyway after cash was taken is held as an overpayment, not applied twice', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3');
  assert.equal(abandonPayRequest(w.collector, r.id).status, 'abandoned');
  cashFor(w, 'A3');
  const late = await poll(r.id);
  assert.equal(late.status, 'succeeded');
  assert.equal(late.heldForReview, true);
  assert.equal(late.receipt, null);
  assert.equal(
    scalar(
      w.db,
      "SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = '4100'",
      [],
      0,
    ),
    100,
    'one fee',
  );
  const ex = listExceptions(w.officer);
  assert.equal(ex.length, 1);
  assert.equal(ex[0]?.kind, 'overpayment');
  assert.equal(ex[0]?.heldKes, 100);
  books(w);
});

test('a callback delivered twice, or polled many times, records one payment', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3', { scenario: 'duplicate_callback' });
  await poll(r.id);
  for (let i = 0; i < 5; i += 1) await poll(r.id, 2_000);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 1);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
  books(w);
});

for (const [scenario, status] of [
  ['insufficient_funds', 'failed'],
  ['wrong_pin', 'failed'],
  ['cancelled_by_user', 'cancelled'],
] as const)
  test(`outcome ${scenario}: nothing is recorded and the stall can be charged again`, async () => {
    const w = await makeWorld();
    const { create, poll } = setup(w);
    const r = await create('A3', { scenario });
    assert.equal((await poll(r.id)).status, status);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
    const again = await create('A3');
    assert.equal(again.id, 'SKU-A3-0302.2');
    assert.equal(again.status, 'pending');
  });

test('no answer before the deadline: timed out, nothing recorded, with plain advice', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3', { scenario: 'timeout_no_callback' });
  const v = await poll(r.id, 95_000);
  assert.equal(v.status, 'timed_out');
  assert.match(v.message, /do not pay twice/);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
});

test('a success that arrives late goes to the exceptions queue and is never applied automatically', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3', { scenario: 'late_success' });
  assert.equal((await poll(r.id, 95_000)).status, 'timed_out');
  const v = await poll(r.id, 15_000);
  assert.equal(v.status, 'needs_review');
  assert.equal(v.needsPerson, true);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
  const ex = listExceptions(w.officer);
  assert.equal(ex[0]?.kind, 'gateway_review');
  assert.match(ex[0]?.advice?.why ?? '', /after the gateway had stopped waiting/);
});

test('a success message that M-Pesa does not confirm is never treated as paid', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3', { scenario: 'callback_then_query_disagree' });
  assert.equal((await poll(r.id)).status, 'needs_review');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
});

test('a success for the wrong amount or reference is held for a person', async () => {
  const w = await makeWorld();
  const iso = (ms: number) => new Date(ms).toISOString();
  const liar: Gateway = {
    config: async () => {
      throw new Error('unused');
    },
    getPayment: async () => {
      throw new Error('unused');
    },
    createPayment: async (input) => ({
      replayed: false,
      payment: {
        id: 'pay_x1',
        reference: input.reference,
        amount: 1,
        currency: 'KES',
        phone_masked: '2547****678',
        status: 'succeeded',
        created_at: iso(w.clock.now()),
        updated_at: iso(w.clock.now()),
        expires_at: iso(w.clock.now() + 90_000),
        flags: [],
        mpesa_receipt: 'QWE9',
      },
    }),
  };
  const v = await createPayRequest(w.collector, { simulator: liar }, true, {
    stallId: w.stalls['A3'] as number,
    kind: 'day',
    phone: '0712345678',
    provider: 'simulator',
    idempotencyKey: 'mismatch-key-1',
    source: 'collector',
  });
  assert.equal(v.status, 'needs_review');
  assert.ok(v.flags.includes('amount_mismatch'));
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
});

test('the gateway being unreachable keeps one request, and a retry with the same key never creates a second payment', async () => {
  const w = await makeWorld();
  const sim = createSimulator({ now: w.clock.now });
  let down = true;
  const flaky: Gateway = {
    config: sim.config,
    getPayment: sim.getPayment,
    createPayment: async (i, k) => {
      if (down) throw new GatewayError(0, 'gateway_unreachable', 'down');
      return sim.createPayment(i, k);
    },
  };
  const input = {
    stallId: w.stalls['A3'] as number,
    kind: 'day' as const,
    phone: '0712345678',
    provider: 'simulator' as const,
    idempotencyKey: 'retry-key-0001',
    source: 'collector' as const,
  };
  const first = await createPayRequest(w.collector, { simulator: flaky }, true, input);
  assert.equal(first.status, 'creating');
  down = false;
  const retry = await createPayRequest(w.collector, { simulator: flaky }, true, input);
  assert.equal(retry.status, 'pending');
  assert.equal(retry.id, first.id);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payment_requests', [], 0), 1);
  assert.equal(sim.state().payments.length, 1);
});

test('a reload mid-payment: the pending request is still there and finishes normally', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  const r = await create('A3');
  assert.equal(listPayRequests(w.collector, w.stalls['A3'] as number)[0]?.id, r.id);
  assert.equal((await poll(r.id)).status, 'succeeded');
});

test('the sandbox needs the acknowledgement, charges a flat KES 1, and the receipt is a test kept out of revenue', async () => {
  const w = await makeWorld();
  const sbx = createSimulator({ now: w.clock.now });
  const gateways: Gateways = { sandbox: sbx };
  const base = {
    stallId: w.stalls['A3'] as number,
    kind: 'day' as const,
    phone: '0712345678',
    provider: 'sandbox' as const,
    source: 'collector' as const,
  };
  assert.equal(
    await code(
      createPayRequest(w.collector, gateways, true, { ...base, idempotencyKey: 'sbx-key-000001' }),
    ),
    'acknowledgement_required',
  );
  assert.equal(sbx.state().payments.length, 0);
  const v = await createPayRequest(w.collector, gateways, true, {
    ...base,
    idempotencyKey: 'sbx-key-000002',
    sandboxAcknowledged: true,
  });
  assert.equal(v.chargedKes, 1);
  assert.equal(v.amountKes, 100, 'the fee stays the schedule; only the test charge is KES 1');
  w.clock.advance(5000);
  const done = await refreshPayRequest(w.collector, gateways, v.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.isTest, true);
  assert.equal(done.receipt?.status, 'sandbox_test');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage', [], 0), 0);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), 0);
  assert.equal(
    await code(
      createPayRequest(w.collector, gateways, true, {
        ...base,
        scenario: 'success',
        idempotencyKey: 'sbx-key-000003',
        sandboxAcknowledged: true,
      }),
    ),
    'unprocessable',
  );
  books(w);
});

test('the mock gateway key caps a payment at KES 1,000: a larger pass is refused with a plain message', async () => {
  const w = await makeWorld();
  const gateways: Gateways = { gateway: createSimulator({ now: w.clock.now, cap: 1000 }) };
  const err = await createPayRequest(w.collector, gateways, true, {
    stallId: w.stalls['A3'] as number,
    kind: 'month',
    phone: '0712345678',
    provider: 'gateway',
    idempotencyKey: 'cap-key-0000001',
    source: 'collector',
  }).catch((e: unknown) => e);
  assert.ok(err instanceof HttpError && err.code === 'over_cap');
  assert.match((err as HttpError).message, /KES 1,800/);
});

test('a number cannot be sent more than a few prompts an hour', async () => {
  const w = await makeWorld();
  const { create, poll } = setup(w);
  for (let i = 0; i < PROMPTS_PER_PHONE_PER_HOUR; i += 1) {
    const r = await create(['A1', 'A2', 'A3', 'A4', 'A5'][i] as string, {
      scenario: 'cancelled_by_user',
    });
    await poll(r.id);
  }
  const err = await create('B1').catch((e: unknown) => e);
  assert.ok(err instanceof HttpError && err.status === 429);
  w.clock.advance(3_700_000);
  assert.equal((await create('B1')).status, 'pending');
});

test('the phone number is never stored: only a mask and a keyed hash', async () => {
  const w = await makeWorld();
  const { create } = setup(w);
  const v = await create('A3', { phone: '0712 345 678' });
  assert.equal(v.phoneMasked, '2547****678');
  assert.match(
    get<{ phone_hash: string }>(w.db, 'SELECT phone_hash FROM payment_requests')?.phone_hash ?? '',
    /^[0-9a-f]{64}$/,
  );
  const dump = JSON.stringify(
    all<Record<string, unknown>>(w.db, 'SELECT * FROM payment_requests').map((r) => ({ ...r })),
  );
  assert.ok(!dump.includes('712345678') && !dump.includes('0712'));
});

test('a registered number is used when the collector does not type one, and a public visitor must type it', async () => {
  const w = await makeWorld();
  const { sim } = setup(w);
  const v = await createPayRequest(w.collector, { simulator: sim }, true, {
    stallId: w.stalls['A3'] as number,
    kind: 'day',
    provider: 'simulator',
    idempotencyKey: 'reg-key-0000001',
    source: 'collector',
  });
  assert.equal(v.phoneMasked, '2547****101', 'the registered 0700000101');
  const pub = w.as({ id: null, name: 'Public', role: 'public', marketIds: [] });
  assert.equal(
    await code(
      createPayRequest(pub, { simulator: sim }, true, {
        stallId: w.stalls['A4'] as number,
        kind: 'day',
        provider: 'simulator',
        idempotencyKey: 'reg-key-0000002',
        source: 'public',
      }),
    ),
    'unprocessable',
  );
});

test('a public payment gets a token, so only its payer can follow it', async () => {
  const w = await makeWorld();
  const { sim } = setup(w);
  const pub = w.as({ id: null, name: 'Public visitor', role: 'public', marketIds: [] });
  await createPayRequest(pub, { simulator: sim }, true, {
    stallId: w.stalls['A3'] as number,
    kind: 'day',
    phone: '0712345678',
    provider: 'simulator',
    idempotencyKey: 'pub-key-0000001',
    source: 'public',
  });
  assert.match(
    get<{ public_token: string }>(w.db, 'SELECT public_token FROM payment_requests')
      ?.public_token ?? '',
    /^[\w-]{20,}$/,
  );
  assert.equal(
    get<{ collector_id: number | null }>(w.db, 'SELECT collector_id FROM payment_requests')
      ?.collector_id,
    null,
  );
});
