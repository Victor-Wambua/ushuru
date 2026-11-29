/**
 * Boots the demo: SQLite (WebAssembly) -> the repo's own schema, seed and Hono app -> a fetch handler
 * for /api/*. Which database file is used, where it is kept and how a request reaches the app are the
 * only things that differ from a Node deployment; the server and domain code are the same files.
 */
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { createApp } from '../../../server/app.ts';
import { DEFAULT_CONFIG, type Config } from '../../../server/config.ts';
import { get, run } from '../../../server/db/core.ts';
import { SCHEMA_VERSION } from '../../../server/db/schema.ts';
import { openSqlJsDb, type SqlJsDb } from '../../../server/db/sqljs.ts';
import { createDemoClock } from '../../../server/domain/clock.ts';
import { createHttpGateway } from '../../../server/gateway/client.ts';
import { createSimulator, type SimulatorState } from '../../../server/gateway/simulator.ts';
import type { Gateways } from '../../../server/domain/payRequests.ts';
import { randomHex } from '../../../server/lib/crypto.ts';
import { DEMO_PIN_HASH } from '../../../server/seed/demoPinHash.ts';
import { DEMO_PIN, seedDemo } from '../../../server/seed/seed.ts';
import { nairobiDate } from '../../../shared/time.ts';
import { CookieJar } from './cookies.ts';
import { GATEWAY_KEY, GATEWAY_URL, SANDBOX_URL } from './gatewayConfig.ts';
import { clearSnapshot, loadSnapshot, saveSnapshot } from './storage.ts';
import { installResponseCookieCapture, makeApiFetch } from './transport.ts';

const SIM_KEY = 'ushuru-demo:simulator';
/** The demo's sign-in PIN is shown on the sign-in page: these accounts and this data are invented. */
export const DEMO_ACCOUNTS = [
  {
    username: 'owner',
    label: 'Owner',
    note: 'Everything: set-up, approvals, defaults, dashboard, demo clock',
  },
  {
    username: 'attendant',
    label: 'Attendant',
    note: 'The counter: customers, new plans, deposits, requests',
  },
  { username: 'viewer', label: 'Viewer', note: 'Read-only: dashboard, plans, records' },
  {
    username: 'amina',
    label: 'Customer (Amina)',
    note: 'Her own plans: schedule, pay by prompt, receipts',
  },
] as const;

export interface Demo {
  /** Whether the demo is being written to IndexedDB (false when the browser blocks storage). */
  persistence: () => 'saved' | 'memory';
  seededOn: string;
  reset: () => Promise<void>;
  pin: string;
}

function loadSimState(): SimulatorState | undefined {
  try {
    const raw = localStorage.getItem(SIM_KEY);
    return raw ? (JSON.parse(raw) as SimulatorState) : undefined;
  } catch {
    return undefined;
  }
}

export async function startDemo(): Promise<Demo> {
  installResponseCookieCapture();
  performance.mark('ush:start');
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  performance.mark('ush:wasm-ready');

  const stored = await loadSnapshot();
  const reuse = !!stored && stored.schema === SCHEMA_VERSION;
  let db: SqlJsDb;
  let seededOn = nairobiDate(Date.now());
  let phoneKey: string;
  try {
    if (!reuse || !stored) throw new Error('seed');
    db = openSqlJsDb(SQL, stored.bytes);
    seededOn = stored.seededOn;
    phoneKey =
      get<{ value: string }>(db, `SELECT value FROM settings WHERE key = 'phone_hash_key'`)
        ?.value ?? '';
    if (!phoneKey) throw new Error('seed');
  } catch {
    db = openSqlJsDb(SQL);
    phoneKey = randomHex(24);
    const now = Date.now();
    await seedDemo(db, {
      now,
      config: { ...DEFAULT_CONFIG, phoneHashKey: phoneKey },
      pinHash: DEMO_PIN_HASH,
      yieldToMain: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    seededOn = nairobiDate(now);
    run(db, `INSERT INTO settings (key, value) VALUES ('phone_hash_key', ?)`, phoneKey);
  }

  performance.mark('ush:data-ready');
  const config: Config = {
    ...DEFAULT_CONFIG,
    phoneHashKey: phoneKey,
    idleTimeoutMs: 20 * 60_000,
    allowScenarios: true,
    demo: true,
  };
  const clock = createDemoClock(db, Date.now);

  // The in-browser simulator keeps its payments in localStorage so a reload mid-payment can resume.
  const sim = createSimulator({
    now: clock.now,
    ...(loadSimState() ? { state: loadSimState() as SimulatorState } : {}),
    onChange: (state) => {
      try {
        localStorage.setItem(SIM_KEY, JSON.stringify(state));
      } catch {
        /* the simulator then lives until the tab closes */
      }
    },
  });
  const gateways: Gateways = {
    simulator: sim,
    gateway: createHttpGateway({ baseUrl: GATEWAY_URL, key: GATEWAY_KEY }),
    sandbox: createHttpGateway({ baseUrl: SANDBOX_URL, key: GATEWAY_KEY }),
  };
  const app = createApp({
    db,
    config,
    now: clock.now,
    sessionNow: Date.now,
    gateways,
    demoClock: clock,
  });
  const jar = new CookieJar(Date.now, 'ushuru-demo:session');

  let saved = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = async () => {
    timer = undefined;
    if (db.isTransaction) return schedule();
    saved = await saveSnapshot({ bytes: db.export(), schema: SCHEMA_VERSION, seededOn });
  };
  const schedule = () => {
    timer ??= setTimeout(() => void persist(), 60);
  };
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      void persist();
    }
  };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  if (!reuse) await persist();

  window.fetch = makeApiFetch({
    app,
    jar,
    realFetch: window.fetch.bind(window),
    // A create, an edit or a sign-in is saved before the page is told it worked; a poll is saved shortly after.
    onWrite: async (_path, method) => {
      if (method === 'GET') return schedule();
      if (timer) clearTimeout(timer);
      await persist();
    },
  });

  return {
    persistence: () => (saved ? 'saved' : 'memory'),
    seededOn,
    pin: DEMO_PIN,
    reset: async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      removeEventListener('pagehide', flush);
      await clearSnapshot();
      try {
        localStorage.removeItem(SIM_KEY);
        sessionStorage.clear();
      } catch {
        /* ignore */
      }
      window.location.hash = '';
      window.location.reload();
    },
  };
}
