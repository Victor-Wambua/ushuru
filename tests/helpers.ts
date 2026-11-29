import type { SqlJsStatic } from 'sql.js';
import { tradingMask, type StallType } from '../shared/fees.ts';
import { startOfNairobiDay } from '../shared/time.ts';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { openSqlJsDb } from '../server/db/sqljs.ts';
import { insert } from '../server/db/core.ts';
import type { Db } from '../server/db/core.ts';
import type { Actor, Ctx } from '../server/domain/context.ts';
import { deriveKeys, type Keys } from '../server/domain/keys.ts';
import { addMarket, addSchedule, addSection, addStall } from '../server/domain/setup.ts';

let sqlJsModule: Promise<SqlJsStatic> | undefined;

/** A fresh, migrated database. `USHURU_TEST_DB=sqljs` runs the same tests on the browser's SQLite build. */
export async function openTestDb(): Promise<Db> {
  if (process.env.USHURU_TEST_DB === 'sqljs') {
    const { default: initSqlJs } = await import('sql.js');
    sqlJsModule ??= initSqlJs();
    return openSqlJsDb(await sqlJsModule);
  }
  return openNodeDb(':memory:');
}

/** A mutable clock set to 09:00 Nairobi on a fixed day (a Monday), so no test depends on the date it runs. */
export function fixedClock(date = '2026-03-02', hour = 9) {
  let t = startOfNairobiDay(date) + hour * 3600 * 1000;
  return {
    now: () => t,
    set: (d: string, h = 9, minute = 0) => {
      t = startOfNairobiDay(d) + (h * 60 + minute) * 60 * 1000;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}
export type Clock = ReturnType<typeof fixedClock>;

export const TEST_SECRET = 'test-secret-not-a-real-secret-0001';
export const PHONE = '0700000101';

export interface World {
  db: Db;
  keys: Keys;
  clock: Clock;
  marketId: number;
  market2Id: number;
  users: { c1: number; c2: number; sup: number; off: number; aud: number; c3: number };
  actors: { c1: Actor; c2: Actor; sup: Actor; off: Actor; aud: Actor; c3: Actor };
  stalls: Record<string, number>;
  /** A context for an actor, sharing the world's clock. */
  as: (a: Actor) => Ctx;
  collector: Ctx;
  supervisor: Ctx;
  officer: Ctx;
  auditor: Ctx;
}

/**
 * One market (SKU, trading Monday to Saturday) with sections A and B, ten stalls, a fee schedule for every kind of
 * stall, a second market (DRB) for scope tests, and one user of each role. The clock starts on Monday 2 March 2026.
 */
export async function makeWorld(date = '2026-03-02'): Promise<World> {
  const db = await openTestDb();
  const keys = await deriveKeys({ secret: TEST_SECRET });
  const clock = fixedClock(date);
  const hash = 'pbkdf2-sha256$1$00$00';
  const user = (username: string, role: string) =>
    insert(
      db,
      'INSERT INTO users (username, name, role, pin_hash, created_at) VALUES (?,?,?,?,?)',
      username,
      username,
      role,
      hash,
      clock.now(),
    );
  const users = {
    c1: user('collector1', 'collector'),
    c2: user('collector2', 'collector'),
    c3: user('collector3', 'collector'),
    sup: user('supervisor', 'supervisor'),
    off: user('officer', 'officer'),
    aud: user('auditor', 'auditor'),
  };
  const base: Actor = { id: null, name: '', role: 'officer', marketIds: [] };
  const setup: Ctx = {
    db,
    now: clock.now,
    actor: { ...base, id: users.off, marketIds: [1, 2] },
    requestId: 't',
    keys,
  };
  const marketId = addMarket(setup, {
    code: 'SKU',
    name: 'Soko Kuu',
    tradingDays: tradingMask([0, 1, 2, 3, 4, 5]),
  });
  const market2Id = addMarket(setup, {
    code: 'DRB',
    name: 'Daraja Bora',
    tradingDays: tradingMask([0, 1, 2, 3, 4, 5, 6]),
  });
  insert(db, 'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)', users.c1, marketId);
  insert(db, 'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)', users.c2, marketId);
  insert(db, 'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)', users.c3, market2Id);
  insert(db, 'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)', users.sup, marketId);
  addSection(setup, marketId, 'A', 'Vegetables');
  addSection(setup, marketId, 'B', 'Clothes');
  addSection(setup, market2Id, 'A', 'General');
  const rates: Record<StallType, [number, number, number]> = {
    mat: [50, 250, 900],
    table: [100, 500, 1800],
    stall: [150, 750, 2700],
    kiosk: [200, 1000, 3600],
  };
  for (const [type, [d, w, m]] of Object.entries(rates))
    for (const id of [marketId, market2Id])
      addSchedule(setup, {
        marketId: id,
        stallType: type as StallType,
        effectiveFrom: '2026-01-01',
        dailyKes: d,
        weeklyKes: w,
        monthlyKes: m,
      });
  const layout: [string, StallType][] = [
    ['A1', 'mat'],
    ['A2', 'mat'],
    ['A3', 'table'],
    ['A4', 'table'],
    ['A5', 'stall'],
    ['B1', 'table'],
    ['B2', 'stall'],
    ['B3', 'stall'],
    ['B4', 'kiosk'],
    ['B5', 'kiosk'],
  ];
  const stalls: Record<string, number> = {};
  for (const [no, type] of layout)
    stalls[no] = await addStall(setup, {
      marketId,
      no,
      stallType: type,
      trader: { firstName: `Trader ${no}`, phone: PHONE },
    });
  stalls['D1'] = await addStall(setup, {
    marketId: market2Id,
    no: 'A1',
    stallType: 'mat',
    trader: { firstName: 'Trader D1' },
  });
  const actors = {
    c1: { id: users.c1, name: 'Collector One', role: 'collector', marketIds: [marketId] },
    c2: { id: users.c2, name: 'Collector Two', role: 'collector', marketIds: [marketId] },
    c3: { id: users.c3, name: 'Collector Three', role: 'collector', marketIds: [market2Id] },
    sup: { id: users.sup, name: 'Supervisor', role: 'supervisor', marketIds: [marketId] },
    off: { id: users.off, name: 'Officer', role: 'officer', marketIds: [marketId, market2Id] },
    aud: { id: users.aud, name: 'Auditor', role: 'auditor', marketIds: [marketId, market2Id] },
  } satisfies Record<string, Actor>;
  const as = (a: Actor): Ctx => ({ db, now: clock.now, actor: a, requestId: 't', keys });
  return {
    db,
    keys,
    clock,
    marketId,
    market2Id,
    users,
    actors,
    stalls,
    as,
    collector: as(actors.c1),
    supervisor: as(actors.sup),
    officer: as(actors.off),
    auditor: as(actors.aud),
  };
}

let n = 0;
/** A unique source reference for a recorded payment. */
export const ref = (prefix = 'test'): string => `${prefix}:${(n += 1)}`;
