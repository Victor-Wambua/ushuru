import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { createUser, isValidPin, resetPin, setUserActive } from '../server/auth.ts';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { all, get, run, scalar } from '../server/db/core.ts';
import { hashSecret, verifySecret } from '../server/lib/crypto.ts';
import { HttpError } from '../server/lib/errors.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { makeWorld, TEST_SECRET } from './helpers.ts';

const PIN = '135790';
const config = {
  ...DEFAULT_CONFIG,
  secret: TEST_SECRET,
  pbkdf2Iterations: 1_000,
  allowScenarios: true,
};

async function web() {
  const w = await makeWorld();
  run(w.db, 'UPDATE users SET pin_hash = ?', await hashSecret(PIN, 1_000));
  const app = createApp({
    db: w.db,
    config,
    keys: w.keys,
    now: w.clock.now,
    gateways: { simulator: createSimulator({ now: w.clock.now }) },
  });
  let n = 0;
  const call = async (path: string, who?: { cookie: string; csrf: string }, body?: unknown) => {
    const res = await app.request(`http://ushuru.test${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        host: 'ushuru.test',
        ...(body === undefined
          ? {}
          : {
              'content-type': 'application/json',
              'idempotency-key': `admin-key-${(n += 1)}-abcdef`,
            }),
        ...(who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // The test reads many different response shapes; the server's own types are checked elsewhere.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = (await res.json().catch(() => ({}))) as { data?: any; error?: { code: string } };
    return { status: res.status, data: json.data, error: json.error };
  };
  const as = async (username: string) => {
    const res = await app.request('http://ushuru.test/api/auth/login', {
      method: 'POST',
      headers: { host: 'ushuru.test', 'content-type': 'application/json' },
      body: JSON.stringify({ username, pin: PIN }),
    });
    const j = (await res.json()) as { data: { csrf: string } };
    return {
      cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] as string,
      csrf: j.data.csrf,
    };
  };
  return { w, call, as };
}

test('the officer sets up the register: stalls, fees, calendar, exemptions, waivers, and the setup page lists them', async () => {
  const { w, call, as } = await web();
  const off = await as('officer');
  assert.equal(
    (
      await call('/api/setup/stalls', off, {
        market: w.marketId,
        no: 'A9',
        stallType: 'table',
        firstName: 'Neo',
        phone: '0700000555',
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call('/api/setup/stalls', off, {
        market: w.marketId,
        no: 'A9',
        stallType: 'table',
        firstName: 'Neo',
      })
    ).error?.code,
    'duplicate_stall',
  );
  assert.equal(
    (
      await call('/api/setup/stalls', off, {
        market: w.marketId,
        no: 'Z9',
        stallType: 'table',
        firstName: 'Neo',
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await call('/api/setup/schedules', off, {
        market: w.marketId,
        stallType: 'mat',
        effectiveFrom: '2026-03-09',
        dailyKes: 60,
        weeklyKes: 300,
        monthlyKes: 900,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call('/api/setup/schedules', off, {
        market: w.marketId,
        stallType: 'mat',
        effectiveFrom: '2026-03-09',
        dailyKes: 60,
        weeklyKes: 300,
        monthlyKes: 900,
      })
    ).error?.code,
    'duplicate_schedule',
  );
  assert.equal(
    (
      await call('/api/setup/schedules', off, {
        market: w.marketId,
        stallType: 'mat',
        effectiveFrom: '2026-03-10',
        dailyKes: 600,
        weeklyKes: 300,
        monthlyKes: 900,
      })
    ).status,
    422,
    'a week cannot cost less than a day',
  );
  assert.equal(
    (
      await call('/api/setup/calendar', off, {
        market: w.marketId,
        date: '2026-03-20',
        kind: 'holiday',
        note: 'Public holiday',
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call('/api/setup/calendar', off, {
        market: w.marketId,
        date: '2026-03-20',
        kind: 'holiday',
        note: '',
      })
    ).error?.code,
    'duplicate_date',
  );
  assert.equal(
    (
      await call('/api/exemptions', off, {
        stallId: w.stalls['A1'],
        fromDate: '2026-03-03',
        toDate: '2026-03-04',
        reason: 'Cleared by the officer',
      })
    ).status,
    201,
  );
  const waiver = await call('/api/waivers', off, {
    market: w.marketId,
    sectionId: null,
    date: '2026-03-02',
    reason: 'Closed by rain',
  });
  assert.equal(waiver.status, 201);
  const setup = await call(`/api/setup?market=${w.marketId}`, off);
  assert.equal(setup.data.stalls.length, 11);
  assert.ok(
    setup.data.schedules.length === 5 &&
      setup.data.calendar.length === 1 &&
      setup.data.waivers.length === 1,
  );
  assert.ok(
    !JSON.stringify(setup.data).includes('0700000555'),
    'the phone is never returned in full',
  );
});

test('a trader’s personal data can be removed while the receipts stay', async () => {
  const { w, call, as } = await web();
  const off = await as('officer');
  const col = await as('collector1');
  await call('/api/charges/cash', col, { stallId: w.stalls['A1'], kind: 'day' });
  const traderId = get<{ id: number }>(w.db, 'SELECT id FROM traders ORDER BY id LIMIT 1')?.id;
  assert.equal((await call(`/api/traders/${traderId}/erase`, off, {})).status, 200);
  const t = get<{ first_name: string; phone_enc: string; erased_at: number }>(
    w.db,
    'SELECT first_name, phone_enc, erased_at FROM traders WHERE id = ?',
    traderId as number,
  );
  assert.deepEqual([t?.first_name, t?.phone_enc], ['Removed', '']);
  assert.ok(t?.erased_at);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
  assert.equal((await call('/api/traders/9999/erase', off, {})).status, 404);
});

test('supervisor and collector: stall status, flags, receipts for staff, reports and periods', async () => {
  const { w, call, as } = await web();
  const sup = await as('supervisor');
  const col = await as('collector1');
  const off = await as('officer');
  assert.equal(
    (await call(`/api/stalls/${w.stalls['A2']}/flag`, col, { reason: 'Shut for a week' })).status,
    201,
  );
  assert.equal(
    (
      await call(`/api/stalls/${w.stalls['A2']}/status`, sup, {
        status: 'inactive',
        reason: 'Trader has left',
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/stalls/${w.stalls['A2']}/status`, sup, {
        status: 'active',
        reason: 'Back',
        fromDate: '2026-03-01',
      })
    ).status,
    422,
  );
  const paid = await call('/api/charges/cash', col, { stallId: w.stalls['A1'], kind: 'day' });
  const receiptId = get<{ id: number }>(
    w.db,
    'SELECT id FROM receipts ORDER BY id DESC LIMIT 1',
  )?.id;
  assert.equal((await call(`/api/receipts/${receiptId}`, sup)).data.code, paid.data.code);
  assert.equal((await call('/api/receipts/999', sup)).status, 404);
  const stall = await call(`/api/stalls/${w.stalls['A1']}`, col);
  assert.equal(stall.data.recent.length, 1);
  assert.equal(
    (await call('/api/disputes', sup, { code: paid.data.code, note: 'Trader says it is wrong' }))
      .status,
    201,
  );
  assert.equal(
    (await call('/api/disputes', sup, { code: 'SKU-000001-00000000', note: 'Not a code' })).status,
    422,
  );
  await call('/api/round/acknowledge', col, { market: w.marketId });
  assert.equal(
    (await call('/api/days/close', sup, { market: w.marketId, date: '2026-03-02' })).status,
    200,
  );
  const rep = await call(`/api/reports/day/2026-03-02?market=${w.marketId}`, sup);
  assert.equal(rep.data.snapshot.figures.collectedKes, 50);
  assert.equal((await call(`/api/reports/day/2026-03-03?market=${w.marketId}`, sup)).status, 404);
  assert.equal((await call(`/api/reports/year/2026?market=${w.marketId}`, sup)).status, 404);
  const periods = await call(`/api/periods?market=${w.marketId}`, off);
  assert.deepEqual(
    periods.data.map((p: { key: string }) => p.key),
    ['2026-03-02'],
  );
  assert.equal((await call('/api/exceptions?status=closed', sup)).status, 200);
  assert.equal((await call('/api/exceptions?status=all', sup)).data.length >= 2, true);
  const resolve = await call(
    `/api/exceptions/${all<{ id: number }>(w.db, "SELECT id FROM exceptions WHERE kind = 'stall_flag'")[0]?.id}/resolve`,
    sup,
    { resolution: 'dismiss', note: 'Checked, it is open' },
  );
  assert.equal(resolve.status, 200);
  assert.equal(
    (await call('/api/months/close', sup, { market: w.marketId, period: '2026-02' })).status,
    409,
  );
  assert.equal((await call('/api/pay/options', col)).data.providers[0], 'simulator');
});

test('a prompt through the staff API: confirming, abandoning, and the collector’s own scope', async () => {
  const { w, call, as } = await web();
  const col = await as('collector1');
  const c2 = await as('collector3');
  const made = await call('/api/charges/prompt', col, {
    stallId: w.stalls['A3'],
    kind: 'day',
    provider: 'simulator',
  });
  assert.equal(made.status, 202);
  assert.equal(made.data.status, 'pending');
  assert.equal((await call(`/api/pay/requests/${made.data.id}`, c2)).status, 403);
  assert.equal((await call('/api/pay/requests/NOPE', col)).status, 404);
  assert.equal(
    (await call(`/api/pay/requests/${made.data.id}/abandon`, col, {})).data.status,
    'abandoned',
  );
  assert.equal(
    (await call(`/api/pay/requests/${made.data.id}/abandon`, col, {})).status,
    409,
    'only a waiting prompt can be cancelled',
  );
  assert.equal(
    (await call('/api/charges/credit', col, { stallId: w.stalls['A3'], kind: 'day' })).error?.code,
    'no_credit',
  );
});

test('users: PINs, usernames and market assignment are validated; a deactivated user cannot sign in', async () => {
  const { w, as } = await web();
  const ctx = w.officer;
  assert.equal(isValidPin('123456'), true);
  assert.equal(isValidPin('12345'), false);
  const bad = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e) => (e instanceof HttpError ? e.code : 'other'),
    );
  assert.equal(
    await bad(
      createUser(ctx, config, {
        username: 'x',
        name: 'X',
        role: 'collector',
        pin: '123456',
        marketIds: [w.marketId],
      }),
    ),
    'unprocessable',
  );
  assert.equal(
    await bad(
      createUser(ctx, config, {
        username: 'newone',
        name: 'N',
        role: 'collector',
        pin: '123',
        marketIds: [w.marketId],
      }),
    ),
    'unprocessable',
  );
  assert.equal(
    await bad(
      createUser(ctx, config, {
        username: 'newone',
        name: 'N',
        role: 'collector',
        pin: '123456',
        marketIds: [],
      }),
    ),
    'unprocessable',
  );
  assert.equal(
    await bad(
      createUser(ctx, config, {
        username: 'newone',
        name: 'N',
        role: 'supervisor',
        pin: '123456',
        marketIds: [],
      }),
    ),
    'unprocessable',
  );
  const id = await createUser(ctx, config, {
    username: 'newone',
    name: 'New One',
    role: 'supervisor',
    pin: '123456',
    marketIds: [w.marketId],
  });
  assert.equal(
    await bad(
      createUser(ctx, config, {
        username: 'newone',
        name: 'N',
        role: 'supervisor',
        pin: '123456',
        marketIds: [w.marketId],
      }),
    ),
    'duplicate_username',
  );
  await resetPin(ctx, config, id, '654321');
  assert.equal(
    await verifySecret(
      '654321',
      get<{ pin_hash: string }>(w.db, 'SELECT pin_hash FROM users WHERE id = ?', id)?.pin_hash ??
        '',
    ),
    true,
  );
  await assert.rejects(resetPin(ctx, config, id, 'abc'));
  setUserActive(ctx, id, false);
  assert.equal((await as('newone').catch(() => ({ cookie: '' }))).cookie, '');
  assert.throws(() => setUserActive(ctx, w.users.off, false));
});

test('the HTTP layer maps rule violations and unknown routes to safe answers', async () => {
  const { call, as } = await web();
  assert.equal((await call('/api/nothing-here')).status, 404);
  const off = await as('officer');
  assert.equal((await call('/api/dashboard?date=2026-02-31', off)).status, 400);
  assert.equal((await call('/api/dashboard?view=year', off)).status, 422);
  assert.equal((await call('/api/stalls/abc', off)).status, 400);
});
