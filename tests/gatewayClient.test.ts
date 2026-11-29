import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHttpGateway, GatewayError } from '../server/gateway/client.ts';
import { createSimulator } from '../server/gateway/simulator.ts';

/**
 * Contract tests: they pin the request and response shapes of the M-Pesa gateway's API
 * (https://github.com/Victor-Wambua/mpesa-gateway, docs/API.md) against a fake `fetch`. The
 * live gateway is never called.
 */
interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(handler: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const seen: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {})),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(seen);
    return handler(seen);
  }) as typeof fetch;
  return { f, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const PAYMENT = {
  id: 'pay_26ab820276ecd6c6e58b17e1',
  reference: 'P0007-I03-2',
  amount: 150,
  currency: 'KES',
  phone_masked: '2547****111',
  status: 'pending',
  created_at: '2026-11-28T11:46:52.581Z',
  updated_at: '2026-11-28T11:46:52.586Z',
  expires_at: '2026-11-28T11:48:22.581Z',
  flags: [],
};

describe('gateway client contract', () => {
  it('sends the publishable key, the idempotency key and the documented body on create', async () => {
    const { f, calls } = fakeFetch(() => json(202, { data: PAYMENT }));
    const gw = createHttpGateway({ baseUrl: 'https://gw.example/', key: 'pk_test' }, () => f);
    const r = await gw.createPayment(
      {
        amount: 150,
        phone: '254712000111',
        reference: 'P0007-I03-2',
        description: 'Rent',
        scenario: 'success',
      },
      'ushuru-key-0001',
    );
    assert.equal(r.replayed, false);
    assert.equal(r.payment.id, PAYMENT.id);
    const c = calls[0] as Seen;
    assert.equal(c.url, 'https://gw.example/v1/payments');
    assert.equal(c.method, 'POST');
    assert.equal(c.headers.Authorization, 'Bearer pk_test');
    assert.equal(c.headers['Idempotency-Key'], 'ushuru-key-0001');
    assert.equal(c.headers['Content-Type'], 'application/json');
    assert.deepEqual(c.body, {
      amount: 150,
      phone: '254712000111',
      reference: 'P0007-I03-2',
      description: 'Rent',
      scenario: 'success',
    });
  });

  it('treats a 200 on create as a replay of the same idempotency key', async () => {
    const { f } = fakeFetch(() => json(200, { data: PAYMENT }));
    const gw = createHttpGateway({ baseUrl: 'https://gw.example', key: 'pk_test' }, () => f);
    assert.equal(
      (
        await gw.createPayment(
          { amount: 150, phone: '254712000111', reference: 'P0007-I03-2' },
          'ushuru-key-0001',
        )
      ).replayed,
      true,
    );
  });

  it('reads a payment by id, url-encoded', async () => {
    const { f, calls } = fakeFetch(() =>
      json(200, { data: { ...PAYMENT, status: 'succeeded', mpesa_receipt: 'MOCKEBFCD9' } }),
    );
    const gw = createHttpGateway({ baseUrl: 'https://gw.example', key: 'pk_test' }, () => f);
    const p = await gw.getPayment('pay_a/b');
    assert.equal(p.status, 'succeeded');
    assert.equal(calls[0]?.url, 'https://gw.example/v1/payments/pay_a%2Fb');
    assert.equal(calls[0]?.method, 'GET');
  });

  it('reads the public config without sending a key', async () => {
    const { f, calls } = fakeFetch(() =>
      json(200, {
        data: {
          mode: 'mock',
          currency: 'KES',
          limits: { amount_min: 1, amount_max: 150000, publishable_key_max_amount: 1000 },
          scenarios: ['success'],
          moves_real_money: false,
        },
      }),
    );
    const gw = createHttpGateway({ baseUrl: 'https://gw.example', key: 'pk_test' }, () => f);
    const c = await gw.config();
    assert.equal(c.limits.publishable_key_max_amount, 1000);
    assert.equal(calls[0]?.headers.Authorization, undefined);
  });

  it('maps documented error shapes and Retry-After', async () => {
    const cases: [number, string, string | undefined, Record<string, string>][] = [
      [422, 'amount_exceeds_key_cap', 'amount', {}],
      [409, 'idempotency_conflict', undefined, {}],
      [409, 'reference_pending', undefined, {}],
      [429, 'rate_limited', undefined, { 'Retry-After': '12' }],
      [401, 'unauthorized', undefined, {}],
    ];
    for (const [status, code, field, headers] of cases) {
      const { f } = fakeFetch(() =>
        json(
          status,
          { error: { code, message: `m ${code}`, ...(field ? { field } : {}) } },
          headers,
        ),
      );
      const gw = createHttpGateway({ baseUrl: 'https://gw.example', key: 'pk_test' }, () => f);
      await assert.rejects(
        gw.createPayment(
          { amount: 1, phone: '254712000111', reference: 'KD1' },
          'ushuru-key-0002',
        ),
        (e: unknown) => {
          assert.ok(e instanceof GatewayError);
          assert.equal(e.status, status);
          assert.equal(e.code, code);
          assert.equal(e.field, field);
          assert.equal(e.retryAfterSeconds, headers['Retry-After'] ? 12 : undefined);
          assert.equal(e.unknownOutcome, false);
          return true;
        },
      );
    }
  });

  it('a lost answer, a server error and a timeout are "unknown outcome": the payment may exist', async () => {
    const down = createHttpGateway(
      { baseUrl: 'https://gw.example', key: 'k' },
      () => (async () => Promise.reject(new TypeError('network down'))) as typeof fetch,
    );
    await assert.rejects(
      down.getPayment('pay_1'),
      (e: unknown) =>
        e instanceof GatewayError &&
        e.status === 0 &&
        e.code === 'gateway_unreachable' &&
        e.unknownOutcome,
    );
    const boom = fakeFetch(() => json(500, { error: { code: 'internal_error', message: 'x' } }));
    await assert.rejects(
      createHttpGateway({ baseUrl: 'https://gw.example', key: 'k' }, () => boom.f).getPayment(
        'pay_1',
      ),
      (e: unknown) => e instanceof GatewayError && e.unknownOutcome,
    );
    const slow = (async (_u: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      })) as typeof fetch;
    const gw = createHttpGateway({ baseUrl: 'https://gw.example', key: 'k' }, () => slow, 15);
    await assert.rejects(
      gw.getPayment('pay_1'),
      (e: unknown) => e instanceof GatewayError && e.code === 'gateway_timeout' && e.unknownOutcome,
    );
  });

  it('refuses an empty or non-JSON success and an error without a body', async () => {
    const empty = fakeFetch(() => json(200, {}));
    await assert.rejects(
      createHttpGateway({ baseUrl: 'https://gw.example', key: 'k' }, () => empty.f).getPayment(
        'pay_1',
      ),
      /empty answer/,
    );
    const html = fakeFetch(() => new Response('<html>', { status: 502 }));
    await assert.rejects(
      createHttpGateway({ baseUrl: 'https://gw.example', key: 'k' }, () => html.f).getPayment(
        'pay_1',
      ),
      (e: unknown) => e instanceof GatewayError && e.status === 502 && e.unknownOutcome,
    );
  });
});

describe('simulator follows the same contract as the gateway', () => {
  it('replays the same key and body, refuses the same key with a different body, and refuses a pending reference', async () => {
    let t = 1_000;
    const sim = createSimulator({ now: () => t });
    const a = await sim.createPayment(
      { amount: 100, phone: '0712000111', reference: 'KD00000001' },
      'ushuru-key-0001',
    );
    const b = await sim.createPayment(
      { amount: 100, phone: '0712000111', reference: 'KD00000001' },
      'ushuru-key-0001',
    );
    assert.equal(b.replayed, true);
    assert.equal(b.payment.id, a.payment.id);
    await assert.rejects(
      sim.createPayment(
        { amount: 200, phone: '0712000111', reference: 'KD00000001' },
        'ushuru-key-0001',
      ),
      (e: unknown) => e instanceof GatewayError && e.code === 'idempotency_conflict',
    );
    await assert.rejects(
      sim.createPayment(
        { amount: 100, phone: '0712000111', reference: 'KD00000001' },
        'ushuru-key-0002',
      ),
      (e: unknown) => e instanceof GatewayError && e.code === 'reference_pending',
    );
    t += 5_000;
    assert.equal((await sim.getPayment(a.payment.id)).status, 'succeeded');
  });

  it('validates input like the gateway does', async () => {
    const sim = createSimulator({ now: () => 0, cap: 100 });
    const bad: [Partial<Parameters<typeof sim.createPayment>[0]>, string, string][] = [
      [{ phone: '12345' }, 'ushuru-key-0001', 'validation_error'],
      [{ amount: 1.5 }, 'ushuru-key-0002', 'validation_error'],
      [{ amount: 500 }, 'ushuru-key-0003', 'amount_exceeds_key_cap'],
      [{ reference: 'bad ref!' }, 'ushuru-key-0004', 'validation_error'],
      [{ scenario: 'nope' }, 'ushuru-key-0005', 'validation_error'],
      [{}, 'short', 'validation_error'],
    ];
    for (const [over, key, code] of bad) {
      await assert.rejects(
        sim.createPayment({ amount: 50, phone: '0712000111', reference: 'KD1', ...over }, key),
        (e: unknown) => e instanceof GatewayError && e.code === code,
      );
    }
    await assert.rejects(
      sim.getPayment('pay_nope'),
      (e: unknown) => e instanceof GatewayError && e.status === 404,
    );
    assert.equal((await sim.config()).limits.publishable_key_max_amount, 100);
  });

  it('can be saved and restored, so a reload mid-payment resumes the same payment', async () => {
    let t = 0;
    let saved = createSimulator({ now: () => t }).state();
    const first = createSimulator({ now: () => t, onChange: (s) => (saved = s) });
    const p = await first.createPayment(
      { amount: 100, phone: '0712000111', reference: 'KD00000009' },
      'ushuru-key-0009',
    );
    t += 5_000;
    const second = createSimulator({ now: () => t, state: JSON.parse(JSON.stringify(saved)) });
    assert.equal((await second.getPayment(p.payment.id)).status, 'succeeded');
  });

  for (const [scenario, after, status] of [
    ['insufficient_funds', 5_000, 'failed'],
    ['wrong_pin', 5_000, 'failed'],
    ['cancelled_by_user', 5_000, 'cancelled'],
    ['timeout_no_callback', 91_000, 'timed_out'],
    ['callback_then_query_disagree', 5_000, 'needs_review'],
    ['duplicate_callback', 5_000, 'succeeded'],
  ] as const) {
    it(`scenario ${scenario} ends as ${status}`, async () => {
      let t = 0;
      const sim = createSimulator({ now: () => t });
      const p = await sim.createPayment(
        { amount: 100, phone: '0712000111', reference: `KD${scenario.length}`, scenario },
        'ushuru-key-scn1',
      );
      assert.equal(p.payment.status, 'pending');
      t += after;
      assert.equal((await sim.getPayment(p.payment.id)).status, status);
    });
  }
});
