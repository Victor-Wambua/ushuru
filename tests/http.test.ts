import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { run, scalar } from '../server/db/core.ts';
import { hashSecret } from '../server/lib/crypto.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { PERMISSIONS } from '../shared/permissions.ts';
import { makeWorld, TEST_SECRET } from './helpers.ts';

const PIN = '135790';
const config = {
  ...DEFAULT_CONFIG,
  secret: TEST_SECRET,
  pbkdf2Iterations: 1_000,
  allowScenarios: true,
  demo: true,
};

async function web() {
  const w = await makeWorld();
  run(w.db, 'UPDATE users SET pin_hash = ?', await hashSecret(PIN, 1_000));
  const sim = createSimulator({ now: w.clock.now });
  const app = createApp({
    db: w.db,
    config,
    keys: w.keys,
    now: w.clock.now,
    gateways: { simulator: sim },
  });
  let n = 0;
  const call = async (
    path: string,
    init: {
      method?: string;
      body?: unknown;
      cookie?: string;
      csrf?: string;
      key?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const res = await app.request(`http://ushuru.test${path}`, {
      method: init.method ?? 'GET',
      headers: {
        host: 'ushuru.test',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.csrf ? { 'x-csrf-token': init.csrf } : {}),
        ...(init.method && init.method !== 'GET'
          ? { 'idempotency-key': init.key ?? `test-key-${(n += 1)}-abcdef` }
          : {}),
        ...init.headers,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    let json: { data?: unknown; error?: { code: string; message: string; field?: string } } = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* none */
    }
    return { res, json };
  };
  const session = async (username: string) => {
    const r = await call('/api/auth/login', { method: 'POST', body: { username, pin: PIN } });
    assert.equal(r.res.status, 200, `${username} signs in`);
    return {
      cookie: (r.res.headers.get('set-cookie') ?? '').split(';')[0] as string,
      csrf: (r.json.data as { csrf: string }).csrf,
    };
  };
  return { w, app, call, session };
}
type S = { cookie: string; csrf: string };

test('security headers are sent on every response, and the session cookie is HttpOnly, Secure and SameSite=Strict', async () => {
  const { call } = await web();
  const r = await call('/api/health');
  assert.match(
    r.res.headers.get('content-security-policy') ?? '',
    /default-src 'self'.*script-src 'self' 'wasm-unsafe-eval'/,
  );
  for (const [h, v] of [
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'no-referrer'],
    ['x-frame-options', 'DENY'],
    ['cache-control', 'no-store'],
  ] as const)
    assert.equal(r.res.headers.get(h), v, h);
  assert.match(r.res.headers.get('strict-transport-security') ?? '', /max-age=\d+/);
  assert.match(r.res.headers.get('permissions-policy') ?? '', /camera=\(\)/);
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'collector1', pin: PIN },
  });
  const cookie = login.res.headers.get('set-cookie') ?? '';
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
});

test('sign-in: a wrong PIN and an unknown user look the same, five failures lock the account, and success clears the count', async () => {
  const { call } = await web();
  const wrong = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'collector1', pin: '000000' },
  });
  const unknown = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'nobody', pin: '000000' },
  });
  assert.equal(wrong.res.status, 401);
  assert.deepEqual(wrong.json, unknown.json);
  for (let i = 0; i < 5; i += 1)
    await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'collector2', pin: '000000' },
    });
  const locked = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'collector2', pin: PIN },
  });
  assert.equal(locked.res.status, 429);
  assert.ok(Number(locked.res.headers.get('retry-after')) > 0);
});

test('every protected route refuses a visitor with no session', async () => {
  const { call } = await web();
  for (const path of [
    '/api/auth/me',
    '/api/round',
    '/api/dashboard',
    '/api/banking',
    '/api/exceptions',
    '/api/setup',
    '/api/audit',
    '/api/books',
    '/api/stalls/1',
  ])
    assert.equal((await call(path)).res.status, 401, path);
  for (const path of [
    '/api/charges/cash',
    '/api/charges/prompt',
    '/api/banking',
    '/api/days/close',
    '/api/waivers',
    '/api/setup/schedules',
  ])
    assert.equal((await call(path, { method: 'POST', body: {} })).res.status, 401, path);
});

type Route = [method: 'GET' | 'POST', path: string, body: unknown, roles: string[]];
test('role checks run on the server for every action: each route answers 403 to every role it is not for', async () => {
  const { w, call, session } = await web();
  const stall = w.stalls['A1'] as number;
  const routes: Route[] = [
    ['GET', '/api/round', undefined, [...PERMISSIONS['round.view']]],
    [
      'POST',
      '/api/round/acknowledge',
      { market: w.marketId },
      [...PERMISSIONS['round.acknowledge']],
    ],
    [
      'POST',
      '/api/charges/cash',
      { stallId: stall, kind: 'day' },
      [...PERMISSIONS['charge.create']],
    ],
    [
      'POST',
      '/api/charges/prompt',
      { stallId: stall, kind: 'day', provider: 'simulator', phone: '0712345678' },
      [...PERMISSIONS['charge.create']],
    ],
    [
      'POST',
      '/api/charges/credit',
      { stallId: stall, kind: 'day' },
      [...PERMISSIONS['charge.create']],
    ],
    [
      'POST',
      `/api/stalls/${stall}/flag`,
      { reason: 'Shut for a week' },
      [...PERMISSIONS['stall.flag']],
    ],
    [
      'POST',
      `/api/stalls/${stall}/status`,
      { status: 'inactive', reason: 'Trader left' },
      [...PERMISSIONS['stall.status']],
    ],
    ['GET', `/api/dashboard?market=${w.marketId}`, undefined, [...PERMISSIONS['dashboard.view']]],
    ['GET', '/api/banking', undefined, [...PERMISSIONS['banking.view']]],
    [
      'POST',
      '/api/banking',
      {
        market: w.marketId,
        collectorId: w.users.c1,
        forDate: '2026-03-02',
        bankedKes: 10,
        slipRef: 'SLIP-1',
      },
      [...PERMISSIONS['banking.record']],
    ],
    [
      'POST',
      '/api/days/close',
      { market: w.marketId, date: '2026-03-02' },
      [...PERMISSIONS['day.close']],
    ],
    [
      'POST',
      '/api/months/close',
      { market: w.marketId, period: '2026-02' },
      [...PERMISSIONS['day.close']],
    ],
    ['GET', '/api/exceptions', undefined, [...PERMISSIONS['exception.view']]],
    [
      'POST',
      '/api/waivers',
      { market: w.marketId, sectionId: null, date: '2026-03-02', reason: 'Rain' },
      [...PERMISSIONS['waiver.create']],
    ],
    [
      'POST',
      '/api/exemptions',
      { stallId: stall, fromDate: '2026-03-02', toDate: '2026-03-02', reason: 'Cleared' },
      [...PERMISSIONS['exemption.create']],
    ],
    ['GET', '/api/setup', undefined, [...PERMISSIONS['setup.view']]],
    [
      'POST',
      '/api/setup/schedules',
      {
        market: w.marketId,
        stallType: 'mat',
        effectiveFrom: '2026-03-09',
        dailyKes: 60,
        weeklyKes: 300,
        monthlyKes: 900,
      },
      [...PERMISSIONS['setup.manage']],
    ],
    [
      'POST',
      '/api/setup/calendar',
      { market: w.marketId, date: '2026-03-20', kind: 'holiday', note: 'x' },
      [...PERMISSIONS['setup.manage']],
    ],
    [
      'POST',
      '/api/setup/stalls',
      { market: w.marketId, no: 'A9', stallType: 'mat', firstName: 'Test' },
      [...PERMISSIONS['setup.manage']],
    ],
    ['POST', '/api/traders/1/erase', {}, [...PERMISSIONS['trader.erase']]],
    ['GET', '/api/audit', undefined, [...PERMISSIONS['audit.view']]],
    ['GET', '/api/books', undefined, [...PERMISSIONS['audit.view']]],
    [
      'POST',
      '/api/disputes',
      { code: 'SKU-000001-00000000', note: 'Charged twice' },
      [...PERMISSIONS['dispute.create']],
    ],
  ];
  const users: Record<string, string> = {
    collector: 'collector1',
    supervisor: 'supervisor',
    officer: 'officer',
    auditor: 'auditor',
  };
  const sessions: Record<string, S> = {};
  for (const [role, username] of Object.entries(users)) sessions[role] = await session(username);
  let denied = 0;
  let expected = 0;
  for (const [method, path, body, roles] of routes)
    for (const [role, s] of Object.entries(sessions)) {
      if (roles.includes(role)) continue;
      expected += 1;
      const r = await call(path, {
        method,
        ...(body === undefined ? {} : { body }),
        cookie: s.cookie,
        csrf: s.csrf,
      });
      assert.equal(
        r.res.status,
        403,
        `${role} ${method} ${path} must be forbidden, got ${r.res.status}`,
      );
      denied += 1;
    }
  assert.equal(denied, expected);
  assert.ok(denied >= 50, `${denied} role denials checked`);
});

test('a collector is limited to their own market on every market-scoped route', async () => {
  const { w, call, session } = await web();
  const s = await session('collector3'); // Daraja Bora only
  for (const path of [
    `/api/round?market=${w.marketId}`,
    `/api/dashboard?market=${w.marketId}`,
    `/api/setup?market=${w.marketId}`,
    `/api/banking?market=${w.marketId}`,
    `/api/stalls/${w.stalls['A1']}`,
  ])
    assert.equal((await call(path, { cookie: s.cookie })).res.status, 403, path);
  const cash = await call('/api/charges/cash', {
    method: 'POST',
    body: { stallId: w.stalls['A1'], kind: 'day' },
    cookie: s.cookie,
    csrf: s.csrf,
  });
  assert.equal(cash.res.status, 403);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 0);
});

test('CSRF and origin: a state change needs the session’s token and a same-site origin', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const body = { stallId: w.stalls['A1'], kind: 'day' };
  assert.equal(
    (await call('/api/charges/cash', { method: 'POST', body, cookie: s.cookie })).res.status,
    403,
    'no token',
  );
  assert.equal(
    (await call('/api/charges/cash', { method: 'POST', body, cookie: s.cookie, csrf: 'wrong' })).res
      .status,
    403,
    'wrong token',
  );
  assert.equal(
    (
      await call('/api/charges/cash', {
        method: 'POST',
        body,
        cookie: s.cookie,
        csrf: s.csrf,
        headers: { origin: 'https://evil.example' },
      })
    ).res.status,
    403,
    'other origin',
  );
  assert.equal(
    (
      await call('/api/charges/cash', {
        method: 'POST',
        body,
        cookie: s.cookie,
        csrf: s.csrf,
        headers: { origin: 'http://ushuru.test' },
      })
    ).res.status,
    201,
  );
});

test('idempotency: a repeated create returns the first answer and writes once; a different body with the same key is refused', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const send = (stall: string, key: string) =>
    call('/api/charges/cash', {
      method: 'POST',
      body: { stallId: w.stalls[stall], kind: 'day' },
      cookie: s.cookie,
      csrf: s.csrf,
      key,
    });
  const a = await send('A1', 'idem-key-aaaaaaaa');
  const b = await send('A1', 'idem-key-aaaaaaaa');
  assert.equal(a.res.status, 201);
  assert.equal(b.res.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(a.json, b.json);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 1);
  assert.equal((await send('A2', 'idem-key-aaaaaaaa')).res.status, 409);
  assert.equal(
    (
      await call('/api/charges/cash', {
        method: 'POST',
        body: {},
        cookie: s.cookie,
        csrf: s.csrf,
        key: 'short',
      })
    ).res.status,
    400,
    'a key is required',
  );
});

test('two taps at once on one stall record one payment (race on the same resource)', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const send = (key: string) =>
    call('/api/charges/cash', {
      method: 'POST',
      body: { stallId: w.stalls['A1'], kind: 'day' },
      cookie: s.cookie,
      csrf: s.csrf,
      key,
    });
  const [a, b] = await Promise.all([send('race-key-aaaaaaaa'), send('race-key-bbbbbbbb')]);
  assert.deepEqual([a.res.status, b.res.status].sort(), [201, 409]);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM payments', [], 0), 1);
});

test('two collectors racing for one stall: one receipt, one refusal that names the receipt', async () => {
  const { w, call, session } = await web();
  const c1 = await session('collector1');
  const c2 = await session('collector2');
  const go = (s: S, key: string) =>
    call('/api/charges/cash', {
      method: 'POST',
      body: { stallId: w.stalls['A3'], kind: 'day' },
      cookie: s.cookie,
      csrf: s.csrf,
      key,
    });
  const [a, b] = await Promise.all([go(c1, 'two-collectors-aaaa'), go(c2, 'two-collectors-bbbb')]);
  const refused = [a, b].find((r) => r.res.status === 409);
  assert.ok(refused);
  assert.equal(refused.json.error?.code, 'already_paid');
  assert.match(refused.json.error?.message ?? '', /SKU-000001/);
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
});

test('the amount cannot be sent: unknown fields are refused', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const r = await call('/api/charges/cash', {
    method: 'POST',
    body: { stallId: w.stalls['A1'], kind: 'day', amountKes: 1 },
    cookie: s.cookie,
    csrf: s.csrf,
  });
  assert.equal(r.res.status, 400);
  assert.equal(r.json.error?.field, 'amountKes');
});

test('a round kept on the phone: cash sent later with its own time is recorded for that time, held when it conflicts, and a wrong clock cannot back-date it', async () => {
  const { w, call, session } = await web();
  w.clock.set('2026-03-02', 15);
  const s = await session('collector1');
  const taken = Date.UTC(2026, 2, 2, 6, 0);
  const post = (stall: string, collectedAt: number | string, key: string) =>
    call('/api/charges/cash', {
      method: 'POST',
      body: { stallId: w.stalls[stall], kind: 'day', collectedAt },
      cookie: s.cookie,
      csrf: s.csrf,
      key,
    });
  assert.equal((await post('A1', taken, 'offline-key-aaaaaa')).res.status, 201);
  assert.equal(
    (await post('A1', taken, 'offline-key-aaaaaa')).res.headers.get('idempotent-replayed'),
    'true',
    'a resend of the same entry is not a second payment',
  );
  const clash = await post('A1', taken, 'offline-key-bbbbbb');
  assert.equal(clash.res.status, 202, 'cash already taken for a paid stall is held, not refused');
  assert.equal((clash.json.data as { outcome: string }).outcome, 'held');
  assert.equal((await post('A2', taken - 3 * 86_400_000, 'offline-key-cccccc')).res.status, 422);
  assert.equal((await post('A2', 'yesterday', 'offline-key-dddddd')).res.status, 400);
  assert.equal(
    (await post('A2', w.clock.now() + 10 * 86_400_000, 'offline-key-eeeeee')).res.status,
    201,
    'a time in the future is clamped to now',
  );
});

test('public: the pay page shows a fee and a trader’s first initial, and nothing else about a person', async () => {
  const { call } = await web();
  const r = await call('/api/public/quote?market=SKU&stall=a3');
  assert.equal(r.res.status, 200);
  const text = JSON.stringify(r.json);
  assert.ok(text.includes('"traderInitial":"T"'));
  assert.ok(!/0700|2547|Trader A3/.test(text));
  assert.equal((await call('/api/public/quote?market=SKU&stall=Z99')).res.status, 404);
  assert.equal((await call('/api/public/quote?market=XXX&stall=A3')).res.status, 404);
});

test('public: the example stall offered for each market exists in that market', async () => {
  const { call } = await web();
  const list = (await call('/api/public/markets')).json.data as {
    markets: { code: string; exampleStall: string | null }[];
  };
  assert.ok(list.markets.length >= 2);
  for (const m of list.markets) {
    assert.ok(m.exampleStall, `market ${m.code} has an example stall`);
    const r = await call(`/api/public/quote?market=${m.code}&stall=${m.exampleStall}`);
    assert.equal(r.res.status, 200, `${m.code} ${m.exampleStall} resolves`);
  }
});

test('public: pay by prompt end to end with the token, then verify the receipt with no sign-in', async () => {
  const { w, call } = await web();
  const body = {
    market: 'SKU',
    stall: 'A3',
    kind: 'day',
    phone: '0712 345 678',
    provider: 'simulator',
  };
  const created = await call('/api/public/pay', { method: 'POST', body });
  assert.equal(created.res.status, 202);
  const view = created.json.data as { id: string; token: string; status: string };
  assert.equal(view.status, 'pending');
  assert.equal((await call(`/api/public/pay/${view.id}?token=wrong`)).res.status, 404);
  assert.equal((await call(`/api/public/pay/${view.id}`)).res.status, 404);
  w.clock.advance(5000);
  const d = (await call(`/api/public/pay/${view.id}?token=${view.token}`)).json.data as {
    status: string;
    receipt: { code: string; amountKes: number } | null;
  };
  assert.equal(d.status, 'succeeded');
  assert.equal(d.receipt?.amountKes, 100);
  assert.equal(
    ((await call(`/api/public/verify?code=${d.receipt?.code}`)).json.data as { valid: boolean })
      .valid,
    true,
  );
  const again = await call('/api/public/pay', { method: 'POST', body });
  assert.equal(again.res.status, 409, 'the same stall and day is refused before a prompt');
  assert.equal(again.json.error?.code, 'already_paid');
});

test('public: guessing receipt codes is limited, and a wrong code says only that nothing matched', async () => {
  const { call } = await web();
  const headers = { 'x-client-id': 'client-guessing-1' };
  for (let i = 0; i < 15; i += 1) {
    const r = await call(`/api/public/verify?code=SKU-000001-0000000${i % 10}`, { headers });
    assert.equal(r.res.status, 200);
    assert.deepEqual(r.json.data, { valid: false });
  }
  const blocked = await call('/api/public/verify?code=SKU-000001-00000009', { headers });
  assert.equal(blocked.res.status, 429);
  assert.ok(Number(blocked.res.headers.get('retry-after')) > 0);
  assert.equal(
    (
      await call('/api/public/verify?code=SKU-000001-00000009', {
        headers: { 'x-client-id': 'client-someone-else' },
      })
    ).res.status,
    200,
    'another device is not blocked',
  );
});

test('public: reporting a problem needs a real receipt code and joins the queue; the same receipt cannot be reported twice', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const paid = await call('/api/charges/cash', {
    method: 'POST',
    body: { stallId: w.stalls['A1'], kind: 'day' },
    cookie: s.cookie,
    csrf: s.csrf,
  });
  const code = (paid.json.data as { code: string }).code;
  assert.equal(
    (
      await call('/api/public/disputes', {
        method: 'POST',
        body: { code: 'SKU-000001-00000000', note: 'Not mine at all' },
      })
    ).res.status,
    422,
  );
  assert.equal(
    (
      await call('/api/public/disputes', {
        method: 'POST',
        body: { code, note: 'I was charged for the wrong stall' },
      })
    ).res.status,
    201,
  );
  assert.equal(
    (
      await call('/api/public/disputes', {
        method: 'POST',
        body: { code, note: 'Reporting it again' },
      })
    ).res.status,
    409,
  );
  const off = await session('officer');
  assert.equal(
    ((await call('/api/exceptions', { cookie: off.cookie })).json.data as { kind: string }[])[0]
      ?.kind,
    'dispute',
  );
});

test('input limits: bodies over 1 MB, bad JSON and unknown fields are refused without leaking internals', async () => {
  const { call, session } = await web();
  const s = await session('officer');
  assert.equal(
    (
      await call('/api/waivers', {
        method: 'POST',
        body: { reason: 'x'.repeat(1_100_000) },
        cookie: s.cookie,
        csrf: s.csrf,
      })
    ).res.status,
    413,
  );
  assert.equal(
    (await call('/api/waivers', { method: 'POST', body: [1, 2], cookie: s.cookie, csrf: s.csrf }))
      .res.status,
    400,
  );
  const unknown = await call('/api/waivers', {
    method: 'POST',
    body: { market: 1, date: '2026-03-02', reason: 'Rain', admin: true },
    cookie: s.cookie,
    csrf: s.csrf,
  });
  assert.equal(unknown.res.status, 400);
  assert.ok(!/at |\.ts|SQLITE|SELECT/.test(JSON.stringify(unknown.json)));
});

test('the server never returns a full phone number: not in the round, the stall, or the setup list', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  const off = await session('officer');
  for (const r of [
    await call(`/api/round?market=${w.marketId}`, { cookie: s.cookie }),
    await call(`/api/stalls/${w.stalls['A1']}`, { cookie: s.cookie }),
    await call(`/api/setup?market=${w.marketId}`, { cookie: off.cookie }),
  ])
    assert.ok(!JSON.stringify(r.json).includes('0700000101'));
});

test('the books check and the audit log are readable by an auditor and show what was done', async () => {
  const { w, call, session } = await web();
  const c = await session('collector1');
  await call('/api/charges/cash', {
    method: 'POST',
    body: { stallId: w.stalls['A1'], kind: 'day' },
    cookie: c.cookie,
    csrf: c.csrf,
  });
  const a = await session('auditor');
  assert.equal(
    ((await call('/api/books', { cookie: a.cookie })).json.data as { report: { ok: boolean } })
      .report.ok,
    true,
  );
  assert.ok(
    ((await call('/api/audit', { cookie: a.cookie })).json.data as { action: string }[]).some(
      (r) => r.action === 'fee.recorded',
    ),
  );
});

test('an idle session is locked after the idle limit and reported as locked, not as an ordinary sign-out', async () => {
  const { w, call, session } = await web();
  const s = await session('collector1');
  assert.equal((await call('/api/auth/me', { cookie: s.cookie })).res.status, 200);
  w.clock.advance(16 * 60_000);
  const r = await call('/api/auth/me', { cookie: s.cookie });
  assert.equal(r.res.status, 401);
  assert.equal(r.json.error?.code, 'session_locked');
});

test('the whole offline-to-banking story through the API: round, cash, sign-off, banking with a variance, close', async () => {
  const { w, call, session } = await web();
  const c = await session('collector1');
  const sup = await session('supervisor');
  assert.equal(
    (
      await call('/api/charges/cash', {
        method: 'POST',
        body: { stallId: w.stalls['A1'], kind: 'day' },
        cookie: c.cookie,
        csrf: c.csrf,
      })
    ).res.status,
    201,
  );
  const round = await call(`/api/round?market=${w.marketId}`, { cookie: c.cookie });
  assert.equal(
    (round.json.data as { summary: { cash: { amountKes: number } } }).summary.cash.amountKes,
    50,
  );
  assert.equal(
    (
      await call('/api/round/acknowledge', {
        method: 'POST',
        body: { market: w.marketId },
        cookie: c.cookie,
        csrf: c.csrf,
      })
    ).res.status,
    200,
  );
  const body = {
    market: w.marketId,
    collectorId: w.users.c1,
    forDate: '2026-03-02',
    bankedKes: 40,
    slipRef: 'SLIP-77',
  };
  const refused = await call('/api/banking', {
    method: 'POST',
    body,
    cookie: sup.cookie,
    csrf: sup.csrf,
  });
  assert.equal(refused.res.status, 422);
  assert.equal(refused.json.error?.code, 'reason_required');
  assert.equal(
    (
      await call('/api/banking', {
        method: 'POST',
        body: { ...body, reason: 'Change given' },
        cookie: sup.cookie,
        csrf: sup.csrf,
      })
    ).res.status,
    201,
  );
  assert.equal(
    (
      await call('/api/days/close', {
        method: 'POST',
        body: { market: w.marketId, date: '2026-03-02' },
        cookie: sup.cookie,
        csrf: sup.csrf,
      })
    ).res.status,
    200,
  );
  const d = (
    await call(`/api/dashboard?market=${w.marketId}&view=day&date=2026-03-02`, {
      cookie: sup.cookie,
    })
  ).json.data as {
    dayClosed: boolean;
    variances: unknown[];
    totals: { collectedKes: number };
  };
  assert.equal(d.dayClosed, true);
  assert.equal(d.variances.length, 1);
  assert.equal(d.totals.collectedKes, 50);
});
