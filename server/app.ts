import { Hono } from 'hono/tiny';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { PERIOD_KINDS, STALL_TYPES } from '../shared/fees.ts';
import { can, type Permission } from '../shared/permissions.ts';
import { nairobiDate } from '../shared/time.ts';
import { COOKIE_NAME, csrfOk, loadSession, login, logout } from './auth.ts';
import type { Config } from './config.ts';
import { all, get } from './db/core.ts';
import type { Db } from './db/core.ts';
import {
  cashAwaiting,
  listBanking,
  listVariances,
  myCash,
  recordBanking,
} from './domain/banking.ts';
import { verifyBooks } from './domain/books.ts';
import { creditBalance, quoteOptions, recordFee } from './domain/charge.ts';
import { closeDay, closeMonth } from './domain/closing.ts';
import { PUBLIC_ACTOR, type Actor, type Ctx } from './domain/context.ts';
import { flagStall, listExceptions, raiseDispute, resolveException } from './domain/exceptions.ts';
import type { Keys } from './domain/keys.ts';
import { trialBalance } from './domain/journal.ts';
import {
  abandonPayRequest,
  createPayRequest,
  listPayRequests,
  refreshPayRequest,
  requestRow,
  type Gateways,
} from './domain/payRequests.ts';
import { receiptById, verifyCode } from './domain/receipts.ts';
import {
  getMarket,
  getStall,
  exampleStallNo,
  listMarkets,
  marketByCode,
  scheduleRows,
  stallByNo,
  stallsOf,
} from './domain/register.ts';
import { dashboard, reportSnapshot } from './domain/reports.ts';
import { acknowledgeRound, ensureRound, roundView } from './domain/rounds.ts';
import { assertMarket } from './domain/scope.ts';
import {
  addCalendarDay,
  addExemption,
  addSchedule,
  addStall,
  addWaiver,
  eraseTrader,
  setStallStatus,
} from './domain/setup.ts';
import { randomHex, sha256Hex } from './lib/crypto.ts';
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  unauthorized,
  unprocessable,
} from './lib/errors.ts';
import { hit } from './lib/rateLimit.ts';
import * as v from './lib/validate.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  keys: Keys;
  /** Business time. */
  now?: () => number;
  /** Real time, for sessions and lockouts. Defaults to `now`. */
  sessionNow?: () => number;
  gateways?: Gateways;
}

type Env = {
  Variables: {
    ctx: Ctx;
    csrf: string;
    text: string;
    requestId: string;
    sessionState: 'ok' | 'idle' | 'none';
  };
};
type C = Context<Env>;

const MAX_BODY = 1_048_576;
/** How far back a round kept on a phone may reach: a collector who has had no signal for two days has a bigger problem. */
const MAX_OFFLINE_AGE_MS = 48 * 3_600_000;
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const PROVIDERS = ['simulator', 'gateway', 'sandbox'] as const;

export function createApp({
  db,
  config,
  keys,
  now = Date.now,
  sessionNow,
  gateways = {},
}: AppDeps) {
  const sNow = sessionNow ?? now;
  const app = new Hono<Env>();
  const running = new Map<string, Promise<void>>();

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomHex(6);
    c.header('X-Request-Id', requestId);
    c.set('requestId', requestId);
    c.set('text', '');
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cache-Control', 'no-store');
  });

  // Cookie auth, so a state-changing request must come from this origin and echo the CSRF token.
  app.use('/api/*', async (c, next) => {
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
    if (mutating) {
      const origin = c.req.header('origin');
      const host = c.req.header('host');
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* rejected below */
        }
        if (!host || originHost !== host) throw forbidden('That request came from another site.');
      }
      const len = Number(c.req.header('content-length') ?? 0);
      if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'That request is too large.');
      const text = await c.req.text();
      if (text.length > MAX_BODY)
        throw new HttpError(413, 'too_large', 'That request is too large.');
      c.set('text', text);
    }
    const session = await loadSession(db, config, sNow, getCookie(c, COOKIE_NAME));
    const requestId = c.get('requestId');
    if (session && session !== 'idle') {
      c.set('ctx', { db, now, actor: session.actor, requestId, keys });
      c.set('csrf', session.csrf);
      c.set('sessionState', 'ok');
      if (
        mutating &&
        !c.req.path.startsWith('/api/public/') &&
        !csrfOk(c.req.header('x-csrf-token'), session.csrf)
      )
        throw forbidden('Your page is out of date. Reload and try again.');
    } else {
      c.set('sessionState', session === 'idle' ? 'idle' : 'none');
    }
    await next();
  });

  const ctxOf = (c: C): Ctx => {
    const ctx = c.get('ctx') as Ctx | undefined;
    if (!ctx) {
      if (c.get('sessionState') === 'idle') {
        deleteCookie(c, COOKIE_NAME, { path: '/' });
        throw new HttpError(
          401,
          'session_locked',
          'You were signed out after a few minutes of no activity. Sign in again.',
        );
      }
      throw unauthorized();
    }
    return ctx;
  };
  /** A visitor on the pay and verify pages: no session, no market, and only the public routes use this. */
  const publicCtx = (c: C): Ctx => ({
    db,
    now,
    actor: PUBLIC_ACTOR,
    requestId: c.get('requestId'),
    keys,
  });
  const perm =
    (...ps: Permission[]): MiddlewareHandler<Env> =>
    async (c, next) => {
      const ctx = ctxOf(c);
      const role = ctx.actor.role;
      if (role === 'public' || !ps.some((p) => can(role, p)))
        throw forbidden(`Your role (${role}) cannot do that.`);
      await next();
    };
  const json = (c: C): Record<string, unknown> => {
    try {
      return v.asObject(JSON.parse(c.get('text') || 'null'));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest('Send a JSON object.');
    }
  };
  const clientKey = (c: C): string => {
    const k = c.req.header('x-client-id') ?? '';
    return /^[\w-]{8,64}$/.test(k) ? k : 'anonymous';
  };

  /**
   * Every create needs an Idempotency-Key. The same key with the same body returns the first answer and does
   * nothing again; the same key with a different body is refused. Concurrent repeats wait for the first.
   */
  const idem: MiddlewareHandler<Env> = async (c, next) => {
    const actorId = (c.get('ctx') as Ctx | undefined)?.actor.id ?? 'public';
    const key = c.req.header('idempotency-key') ?? '';
    if (!/^[\x21-\x7e]{8,128}$/.test(key))
      throw badRequest(
        'Send an Idempotency-Key header of 8 to 128 characters.',
        undefined,
        'idempotency_key_required',
      );
    const scope = `${actorId}|${c.req.method} ${c.req.path}`;
    const hash = await sha256Hex(c.get('text'));
    const id = `${scope}|${key}`;
    const prior = running.get(id);
    if (prior) await prior.catch(() => undefined);
    const stored = get<{ request_hash: string; status: number; response: string }>(
      db,
      'SELECT request_hash, status, response FROM idempotency_keys WHERE key = ? AND scope = ?',
      key,
      scope,
    );
    if (stored) {
      if (stored.request_hash !== hash)
        throw conflict(
          'That Idempotency-Key was already used for a different request.',
          'idempotency_conflict',
        );
      return new Response(stored.response, {
        status: stored.status,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
      });
    }
    let release: () => void = () => undefined;
    running.set(id, new Promise<void>((r) => (release = r)));
    try {
      await next();
      const res = c.res;
      if (res.status >= 200 && res.status < 300) {
        const body = await res.clone().text();
        db.prepare(
          'INSERT OR IGNORE INTO idempotency_keys (key, scope, request_hash, status, response, created_at) VALUES (?,?,?,?,?,?)',
        ).run(key, scope, hash, res.status, body, sNow());
      }
    } finally {
      running.delete(id);
      release();
    }
    return undefined;
  };

  const idOf = (c: C, name = 'id') => v.id(c.req.param(name), name);
  const keyOf = (c: C): string => c.req.header('idempotency-key') as string;
  const ok = (c: C, data: unknown, status: 200 | 201 | 202 = 200) => c.json({ data }, status);
  const marketParam = (c: C, ctx: Ctx): number => {
    const q = c.req.query('market');
    const id = q ? v.id(q, 'market') : (ctx.actor.marketIds[0] ?? 0);
    if (!id) throw notFound('No market is assigned to you yet.');
    assertMarket(ctx, id);
    return id;
  };
  const stallInScope = (ctx: Ctx, id: number) => {
    const stall = getStall(db, id);
    assertMarket(ctx, stall.marketId);
    return stall;
  };

  // ---- auth -----------------------------------------------------------------------------------
  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/auth/login', async (c) => {
    const body = json(c);
    v.only(body, ['username', 'pin']);
    const s = await login(
      db,
      config,
      sNow,
      v.str(body, 'username', { max: 40 }),
      typeof body.pin === 'string' ? body.pin : '',
    );
    setCookie(c, COOKIE_NAME, s.token, {
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    db.prepare(
      `INSERT INTO audit_log (at, actor_id, actor_name, actor_role, action, entity, entity_id, request_id) VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      now(),
      s.actor.id,
      s.actor.name,
      s.actor.role,
      'auth.login',
      'user',
      String(s.actor.id),
      'login',
    );
    return ok(c, { csrf: s.csrf, user: publicUser(s.actor) });
  });
  app.post('/api/auth/logout', async (c) => {
    await logout(db, getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return ok(c, { ok: true });
  });
  app.get('/api/auth/me', (c) => {
    const ctx = ctxOf(c);
    return ok(c, {
      csrf: c.get('csrf'),
      user: publicUser(ctx.actor),
      today: nairobiDate(now()),
      demo: config.demo,
      allowScenarios: config.allowScenarios,
      idleTimeoutMs: config.idleTimeoutMs,
      markets: ctx.actor.marketIds.map((id) => {
        const m = getMarket(db, id);
        return { id: m.id, code: m.code, name: m.name };
      }),
    });
  });

  // ---- the collector's round -------------------------------------------------------------------
  app.get('/api/round', perm('round.view'), (c) => {
    const ctx = ctxOf(c);
    return ok(c, roundView(ctx, marketParam(c, ctx)));
  });
  app.post('/api/round/acknowledge', perm('round.acknowledge'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market']);
    return ok(c, acknowledgeRound(ctxOf(c), v.id(b.market, 'market')));
  });
  app.get('/api/pay/options', (c) => {
    ctxOf(c);
    return ok(c, { providers: Object.keys(gateways), allowScenarios: config.allowScenarios });
  });

  app.post('/api/charges/prompt', perm('charge.create'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['stallId', 'kind', 'phone', 'provider', 'scenario', 'sandboxAcknowledged']);
    const ctx = ctxOf(c);
    const stall = stallInScope(ctx, v.id(b.stallId, 'stallId'));
    ensureRound(ctx, stall.marketId);
    const view = await createPayRequest(ctx, gateways, config.allowScenarios, {
      stallId: stall.id,
      kind: v.oneOf(b, 'kind', PERIOD_KINDS),
      ...(b.phone === undefined ? {} : { phone: v.str(b, 'phone', { max: 20, optional: true }) }),
      provider: v.oneOf(b, 'provider', PROVIDERS),
      ...(b.scenario === undefined ? {} : { scenario: v.str(b, 'scenario', { max: 40 }) }),
      idempotencyKey: keyOf(c),
      sandboxAcknowledged: b.sandboxAcknowledged === true,
      source: 'collector',
    });
    return ok(c, view, 202);
  });
  app.post('/api/charges/cash', perm('charge.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['stallId', 'kind', 'collectedAt']);
    const ctx = ctxOf(c);
    const stall = stallInScope(ctx, v.id(b.stallId, 'stallId'));
    ensureRound(ctx, stall.marketId);
    // A round kept on the phone sends the time each cash entry was taken. A time in the future is clamped to now;
    // one older than two days is refused, so a wrong clock cannot back-date a receipt.
    let receivedAt: number | undefined;
    if (b.collectedAt !== undefined) {
      const t = b.collectedAt;
      if (typeof t !== 'number' || !Number.isSafeInteger(t))
        throw badRequest('That time is not valid.', 'collectedAt');
      if (t < now() - MAX_OFFLINE_AGE_MS)
        throw unprocessable(
          'That cash was taken more than two days ago. Ask your supervisor to deal with it.',
          'collectedAt',
          'too_old',
        );
      receivedAt = Math.min(t, now());
    }
    const r = recordFee(ctx, {
      stallId: stall.id,
      kind: v.oneOf(b, 'kind', PERIOD_KINDS),
      channel: 'cash',
      sourceRef: `cash:${ctx.actor.id}:${keyOf(c)}`,
      mode: receivedAt === undefined ? 'live' : 'taken',
      ...(receivedAt === undefined ? {} : { receivedAt }),
      collectorId: ctx.actor.id,
    });
    return ok(c, r, r.outcome === 'recorded' ? 201 : 202);
  });
  app.post('/api/charges/credit', perm('charge.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['stallId', 'kind']);
    const ctx = ctxOf(c);
    const stall = stallInScope(ctx, v.id(b.stallId, 'stallId'));
    ensureRound(ctx, stall.marketId);
    const r = recordFee(ctx, {
      stallId: stall.id,
      kind: v.oneOf(b, 'kind', PERIOD_KINDS),
      channel: 'credit',
      sourceRef: `credit:${ctx.actor.id}:${keyOf(c)}`,
      mode: 'live',
      collectorId: ctx.actor.id,
    });
    return ok(c, r, 201);
  });
  app.get('/api/pay/requests/:id', perm('round.view'), async (c) => {
    const ctx = ctxOf(c);
    const row = requestRow(db, c.req.param('id'));
    if (!row) throw notFound('We could not find that payment.');
    assertMarket(ctx, row.market_id);
    return ok(c, await refreshPayRequest(ctx, gateways, row.id));
  });
  app.post('/api/pay/requests/:id/abandon', perm('charge.create'), idem, (c) => {
    const ctx = ctxOf(c);
    const row = requestRow(db, c.req.param('id'));
    if (!row) throw notFound('We could not find that payment.');
    assertMarket(ctx, row.market_id);
    return ok(c, abandonPayRequest(ctx, row.id));
  });

  app.get('/api/stalls/:id', perm('round.view', 'dashboard.view', 'setup.view'), (c) => {
    const ctx = ctxOf(c);
    const stall = stallInScope(ctx, idOf(c));
    const market = getMarket(db, stall.marketId);
    const today = nairobiDate(now());
    return ok(c, {
      stall,
      market: { id: market.id, code: market.code, name: market.name },
      today,
      creditKes: creditBalance(db, stall.id),
      options: quoteOptions(db, market, stall, today),
      requests: listPayRequests(ctx, stall.id).filter(
        (r) => r.status === 'pending' || r.status === 'creating',
      ),
      recent: all<{ id: number }>(
        db,
        `SELECT r.id FROM receipts r WHERE r.stall_id = ? ORDER BY r.id DESC LIMIT 8`,
        stall.id,
      ).map((r) => receiptById(db, r.id)),
    });
  });
  app.post('/api/stalls/:id/flag', perm('stall.flag'), idem, (c) => {
    const b = json(c);
    v.only(b, ['reason']);
    return ok(
      c,
      { id: flagStall(ctxOf(c), idOf(c), v.str(b, 'reason', { min: 3, max: 200 })) },
      201,
    );
  });
  app.post('/api/stalls/:id/status', perm('stall.status'), idem, (c) => {
    const b = json(c);
    v.only(b, ['status', 'reason', 'fromDate']);
    setStallStatus(
      ctxOf(c),
      idOf(c),
      v.oneOf(b, 'status', ['active', 'inactive'] as const),
      v.str(b, 'reason', { min: 3, max: 200 }),
      b.fromDate === undefined ? undefined : v.date(b, 'fromDate'),
    );
    return ok(c, { ok: true });
  });
  app.get('/api/receipts/:id', perm('report.view'), (c) => {
    const ctx = ctxOf(c);
    const r = get<{ market_id: number }>(
      db,
      'SELECT market_id FROM receipts WHERE id = ?',
      idOf(c),
    );
    if (!r) throw notFound('We could not find that receipt.');
    assertMarket(ctx, r.market_id);
    return ok(c, receiptById(db, idOf(c)));
  });

  // ---- supervisor and officer -------------------------------------------------------------------
  app.get('/api/dashboard', perm('dashboard.view'), (c) => {
    const ctx = ctxOf(c);
    const view = (c.req.query('view') ?? 'day') as 'day' | 'week' | 'month';
    const date = c.req.query('date') ?? nairobiDate(now());
    if (!v.isDateText(date)) throw badRequest('Use a date like 2026-11-28.', 'date');
    return ok(c, dashboard(ctx, { marketId: marketParam(c, ctx), view, date }));
  });
  app.get('/api/banking', perm('banking.view'), (c) => {
    const ctx = ctxOf(c);
    const marketId = marketParam(c, ctx);
    if (ctx.actor.role === 'collector')
      return ok(c, {
        awaiting: myCash(ctx, marketId).filter((r) => r.outstandingKes > 0),
        history: listBanking(db, marketId).filter((b) => b.collectorId === ctx.actor.id),
        variances: [],
      });
    return ok(c, {
      awaiting: cashAwaiting(db, marketId),
      history: listBanking(db, marketId),
      variances: listVariances(db, marketId, '2000-01-01', nairobiDate(now())),
    });
  });
  app.post('/api/banking', perm('banking.record'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'collectorId', 'forDate', 'bankedKes', 'slipRef', 'reason']);
    const row = recordBanking(ctxOf(c), {
      marketId: v.id(b.market, 'market'),
      collectorId: v.id(b.collectorId, 'collectorId'),
      forDate: v.date(b, 'forDate'),
      bankedKes: v.kes(b, 'bankedKes', { min: 0 }),
      slipRef: v.str(b, 'slipRef', { max: 30 }),
      reason: v.str(b, 'reason', { optional: true, max: 300 }),
    });
    return ok(c, row, 201);
  });
  app.post('/api/days/close', perm('day.close'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'date', 'overrideNote']);
    return ok(
      c,
      closeDay(ctxOf(c), {
        marketId: v.id(b.market, 'market'),
        date: v.date(b, 'date'),
        overrideNote: v.str(b, 'overrideNote', { optional: true, max: 300 }),
      }),
    );
  });
  app.post('/api/months/close', perm('day.close'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'period']);
    return ok(
      c,
      closeMonth(ctxOf(c), { marketId: v.id(b.market, 'market'), period: v.period(b, 'period') }),
    );
  });
  app.get('/api/reports/:kind/:key', perm('report.view'), (c) => {
    const ctx = ctxOf(c);
    const kind = c.req.param('kind');
    if (kind !== 'day' && kind !== 'month') throw notFound();
    return ok(c, reportSnapshot(ctx, marketParam(c, ctx), kind, c.req.param('key')));
  });
  app.get('/api/periods', perm('report.view'), (c) => {
    const ctx = ctxOf(c);
    return ok(
      c,
      all(
        db,
        `SELECT p.kind, p.key, p.closed_at AS closedAt, u.name AS closedBy, p.override_note AS overrideNote
           FROM periods p LEFT JOIN users u ON u.id = p.closed_by WHERE p.market_id = ? ORDER BY p.key DESC LIMIT 60`,
        marketParam(c, ctx),
      ),
    );
  });
  app.get('/api/exceptions', perm('exception.view'), (c) => {
    const s = c.req.query('status');
    return ok(c, listExceptions(ctxOf(c), s === 'closed' || s === 'all' ? s : 'open'));
  });
  app.post('/api/exceptions/:id/resolve', perm('exception.resolve', 'stall.status'), idem, (c) => {
    const b = json(c);
    v.only(b, ['resolution', 'note', 'targetStall']);
    return ok(
      c,
      resolveException(ctxOf(c), idOf(c), {
        resolution: v.str(b, 'resolution', { max: 30 }),
        note: v.str(b, 'note', { optional: true, max: 300 }),
        ...(b.targetStall === undefined
          ? {}
          : { targetStall: v.str(b, 'targetStall', { max: 6, optional: true }) }),
      }),
    );
  });
  app.post('/api/disputes', perm('dispute.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['code', 'note']);
    const ctx = ctxOf(c);
    const verified = verifyCode(db, keys, v.str(b, 'code', { max: 40 }));
    if (!verified.valid) throw unprocessable('No receipt matches that code.', 'code', 'not_found');
    const rec = get<{ id: number }>(
      db,
      'SELECT id FROM receipts WHERE series = ? AND no = ?',
      ...splitNo(verified.receiptNo),
    );
    return ok(
      c,
      { id: raiseDispute(ctx, rec?.id ?? 0, v.str(b, 'note', { min: 5, max: 300 })) },
      201,
    );
  });
  app.post('/api/waivers', perm('waiver.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'sectionId', 'date', 'reason']);
    return ok(
      c,
      addWaiver(ctxOf(c), {
        marketId: v.id(b.market, 'market'),
        sectionId:
          b.sectionId === null || b.sectionId === undefined ? null : v.id(b.sectionId, 'sectionId'),
        date: v.date(b, 'date'),
        reason: v.str(b, 'reason', { min: 3, max: 200 }),
      }),
      201,
    );
  });
  app.post('/api/exemptions', perm('exemption.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['stallId', 'fromDate', 'toDate', 'reason']);
    return ok(
      c,
      {
        id: addExemption(ctxOf(c), {
          stallId: v.id(b.stallId, 'stallId'),
          fromDate: v.date(b, 'fromDate'),
          toDate: v.date(b, 'toDate'),
          reason: v.str(b, 'reason', { min: 3, max: 200 }),
        }),
      },
      201,
    );
  });

  // ---- set-up ---------------------------------------------------------------------------------
  app.get('/api/setup', perm('setup.view'), (c) => {
    const ctx = ctxOf(c);
    const marketId = marketParam(c, ctx);
    const market = getMarket(db, marketId);
    return ok(c, {
      market: {
        id: market.id,
        code: market.code,
        name: market.name,
        tradingDays: market.tradingDays,
      },
      sections: all(
        db,
        'SELECT id, code, name FROM sections WHERE market_id = ? ORDER BY code',
        marketId,
      ),
      stalls: stallsOf(db, marketId),
      schedules: scheduleRows(db, marketId),
      calendar: all(
        db,
        `SELECT date, kind, note FROM market_calendar WHERE market_id = ? ORDER BY date DESC LIMIT 30`,
        marketId,
      ),
      waivers: all(
        db,
        `SELECT w.date, w.reason, s.name AS section FROM waivers w LEFT JOIN sections s ON s.id = w.section_id WHERE w.market_id = ? ORDER BY w.date DESC LIMIT 20`,
        marketId,
      ),
      users: all(
        db,
        `SELECT u.name, u.role, u.username FROM users u WHERE u.active = 1 AND (u.role IN ('officer','auditor') OR u.id IN (SELECT user_id FROM user_markets WHERE market_id = ?)) ORDER BY u.role, u.name`,
        marketId,
      ),
      stallTypes: STALL_TYPES,
    });
  });
  app.post('/api/setup/schedules', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'stallType', 'effectiveFrom', 'dailyKes', 'weeklyKes', 'monthlyKes']);
    return ok(
      c,
      {
        id: addSchedule(ctxOf(c), {
          marketId: v.id(b.market, 'market'),
          stallType: v.oneOf(b, 'stallType', STALL_TYPES),
          effectiveFrom: v.date(b, 'effectiveFrom'),
          dailyKes: v.kes(b, 'dailyKes'),
          weeklyKes: v.kes(b, 'weeklyKes'),
          monthlyKes: v.kes(b, 'monthlyKes'),
        }),
      },
      201,
    );
  });
  app.post('/api/setup/calendar', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['market', 'date', 'kind', 'note']);
    return ok(
      c,
      {
        id: addCalendarDay(ctxOf(c), {
          marketId: v.id(b.market, 'market'),
          date: v.date(b, 'date'),
          kind: v.oneOf(b, 'kind', ['holiday', 'extra'] as const),
          note: v.str(b, 'note', { optional: true, max: 120 }),
        }),
      },
      201,
    );
  });
  app.post('/api/setup/stalls', perm('setup.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['market', 'no', 'stallType', 'firstName', 'phone']);
    const phone = v.str(b, 'phone', { optional: true, max: 20 });
    const id = await addStall(ctxOf(c), {
      marketId: v.id(b.market, 'market'),
      no: v.str(b, 'no', { max: 4 }),
      stallType: v.oneOf(b, 'stallType', STALL_TYPES),
      trader: { firstName: v.str(b, 'firstName', { max: 40 }), ...(phone ? { phone } : {}) },
    });
    return ok(c, { id }, 201);
  });
  app.post('/api/traders/:id/erase', perm('trader.erase'), idem, (c) => {
    eraseTrader(ctxOf(c), idOf(c));
    return ok(c, { ok: true });
  });

  app.get('/api/audit', perm('audit.view'), (c) =>
    ok(
      c,
      all(
        db,
        `SELECT id, at, actor_name AS actorName, actor_role AS actorRole, action, entity, entity_id AS entityId, detail FROM audit_log ORDER BY id DESC LIMIT 120`,
      ),
    ),
  );
  app.get('/api/books', perm('audit.view'), (c) =>
    ok(c, { report: verifyBooks(db), trialBalance: trialBalance(db) }),
  );

  // ---- public: pay a stall fee and verify a receipt, with no sign-in ---------------------------------
  app.get('/api/public/markets', (c) => {
    hit(
      db,
      sNow(),
      `public:markets:${clientKey(c)}`,
      120,
      600_000,
      'Too many requests. Wait a few minutes and try again.',
    );
    return ok(c, {
      markets: listMarkets(db).map((m) => ({
        code: m.code,
        name: m.name,
        exampleStall: exampleStallNo(db, m.id),
      })),
      providers: Object.keys(gateways),
      allowScenarios: config.allowScenarios,
      today: nairobiDate(now()),
    });
  });
  app.get('/api/public/quote', (c) => {
    hit(
      db,
      sNow(),
      `public:quote:${clientKey(c)}`,
      60,
      600_000,
      'Too many lookups. Wait a few minutes and try again.',
    );
    const market = marketByCode(db, c.req.query('market') ?? '');
    const stall = market
      ? stallByNo(db, market.id, (c.req.query('stall') ?? '').trim())
      : undefined;
    if (!market || !stall)
      throw notFound(
        'There is no such stall in that market. Check the stall number on the stall itself.',
      );
    const today = nairobiDate(now());
    return ok(c, {
      market: { code: market.code, name: market.name },
      stall: { no: stall.no, section: stall.sectionName, typeLabel: stall.stallType },
      // Only the first letter of the first name, so the person paying can tell they have the right stall.
      traderInitial: stall.traderName ? stall.traderName.slice(0, 1).toUpperCase() : null,
      today,
      options: quoteOptions(db, market, stall, today),
    });
  });
  app.post('/api/public/pay', idem, async (c) => {
    hit(
      db,
      sNow(),
      `public:pay:${clientKey(c)}`,
      12,
      600_000,
      'Too many payment attempts from this device. Wait a few minutes.',
    );
    const b = json(c);
    v.only(b, ['market', 'stall', 'kind', 'phone', 'provider', 'scenario', 'sandboxAcknowledged']);
    const market = marketByCode(db, v.str(b, 'market', { max: 3 }));
    const stall = market ? stallByNo(db, market.id, v.str(b, 'stall', { max: 4 })) : undefined;
    if (!market || !stall) throw notFound('There is no such stall in that market.');
    const view = await createPayRequest(publicCtx(c), gateways, config.allowScenarios, {
      stallId: stall.id,
      kind: v.oneOf(b, 'kind', PERIOD_KINDS),
      phone: v.str(b, 'phone', { max: 20 }),
      provider: v.oneOf(b, 'provider', PROVIDERS),
      ...(b.scenario === undefined ? {} : { scenario: v.str(b, 'scenario', { max: 40 }) }),
      idempotencyKey: keyOf(c),
      sandboxAcknowledged: b.sandboxAcknowledged === true,
      source: 'public',
    });
    const row = requestRow(db, view.id);
    return ok(c, { ...view, token: row?.public_token ?? null }, 202);
  });
  app.get('/api/public/pay/:id', async (c) => {
    hit(
      db,
      sNow(),
      `public:poll:${clientKey(c)}`,
      600,
      600_000,
      'Too many requests. Wait a minute and try again.',
    );
    const row = requestRow(db, c.req.param('id'));
    const token = c.req.query('token') ?? '';
    // The same answer for a wrong id and a wrong token, so request ids cannot be probed.
    if (!row || !row.public_token || row.public_token !== token)
      throw notFound('We could not find that payment.');
    return ok(c, await refreshPayRequest(publicCtx(c), gateways, row.id));
  });
  app.get('/api/public/verify', (c) => {
    const k = clientKey(c);
    hit(
      db,
      sNow(),
      `verify:any:${k}`,
      120,
      600_000,
      'Too many checks from this device. Wait a few minutes and try again.',
    );
    const result = verifyCode(db, keys, (c.req.query('code') ?? '').slice(0, 40));
    if (!result.valid)
      hit(
        db,
        sNow(),
        `verify:miss:${k}`,
        15,
        600_000,
        'Too many codes that did not match. Wait ten minutes and try again.',
      );
    return ok(c, result);
  });
  app.post('/api/public/disputes', idem, (c) => {
    hit(
      db,
      sNow(),
      `public:dispute:${clientKey(c)}`,
      5,
      3_600_000,
      'Too many reports from this device. Wait an hour.',
    );
    const b = json(c);
    v.only(b, ['code', 'note']);
    const verified = verifyCode(db, keys, v.str(b, 'code', { max: 40 }));
    if (!verified.valid) throw unprocessable('No receipt matches that code.', 'code', 'not_found');
    const rec = get<{ id: number }>(
      db,
      'SELECT id FROM receipts WHERE series = ? AND no = ?',
      ...splitNo(verified.receiptNo),
    );
    raiseDispute(publicCtx(c), rec?.id ?? 0, v.str(b, 'note', { min: 5, max: 300 }));
    return ok(c, { ok: true }, 201);
  });

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'We could not find that.' } }, 404),
  );
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const retry = (err as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry) c.header('Retry-After', String(retry));
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.field ? { field: err.field } : {}),
          },
        },
        err.status as 400,
      );
    }
    const msg = err instanceof Error ? err.message : 'unknown';
    // Database constraint failures are our own rules refusing a write: say so without internals.
    if (
      /append-only|exceed|never edited|never deleted|gapless|below zero|only be released|decided once|final|UNIQUE/.test(
        msg,
      )
    )
      return c.json(
        {
          error: {
            code: 'rule_violation',
            message: 'That change would break a money rule, so it was not made.',
          },
        },
        409,
      );
    console.error(
      JSON.stringify({
        level: 'error',
        requestId: c.get('requestId'),
        path: c.req.path,
        message: msg.slice(0, 200),
      }),
    );
    return c.json(
      {
        error: {
          code: 'internal',
          message: 'Something went wrong on our side. Nothing was saved. Try again.',
        },
      },
      500,
    );
  });

  return app;
}

/** `SKU-000123` or `T-SKU-000009` into the series and the number. */
function splitNo(receiptNo: string): [string, number] {
  const i = receiptNo.lastIndexOf('-');
  return [receiptNo.slice(0, i), Number(receiptNo.slice(i + 1))];
}

function publicUser(a: Actor) {
  return { id: a.id, name: a.name, role: a.role };
}
