import { isMarketDay, tradingMask, type StallType } from '../../shared/fees.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/core.ts';
import { all, get, insert } from '../db/core.ts';
import { cashRows, recordBanking } from '../domain/banking.ts';
import { planCharge, recordFee } from '../domain/charge.ts';
import { closeDay } from '../domain/closing.ts';
import { PUBLIC_ACTOR, type Actor, type Ctx } from '../domain/context.ts';
import { flagStall, listExceptions, raiseDispute, resolveException } from '../domain/exceptions.ts';
import { deriveKeys } from '../domain/keys.ts';
import { createPayRequest, refreshPayRequest } from '../domain/payRequests.ts';
import { calendarFor, getMarket, stallsOf } from '../domain/register.ts';
import { acknowledgeRound, ensureRound } from '../domain/rounds.ts';
import {
  addExemption,
  addMarket,
  addSchedule,
  addSection,
  addStall,
  addWaiver,
} from '../domain/setup.ts';
import { createSimulator } from '../gateway/simulator.ts';
import { DEMO_ACCOUNTS, DEMO_PIN } from '../../shared/demo.ts';

/**
 * Synthetic data for the demo and the tests. Every name, number and amount is invented, and the fee rates are
 * invented too: they are not any county's schedule. Phone numbers are in the 0700 000 xxx block. History is built
 * by running the real domain code day by day on a stepping clock, so every receipt, cash entry, banking slip and
 * closed day was made by the same rules as a live one. The data is dated relative to `now`, so the weeks and the
 * month on the dashboard are filled whatever day the demo is opened.
 */
export { DEMO_ACCOUNTS, DEMO_PIN };
export const HISTORY_DAYS = 21;

export interface SeedOptions {
  now: number;
  config: Config;
  /** PBKDF2 hash of DEMO_PIN, precomputed so opening the demo does not spend CPU deriving it. */
  pinHash: string;
  yieldToMain?: () => Promise<void>;
}

const FIRST_NAMES = [
  'Amina',
  'Baraka',
  'Chao',
  'Dalila',
  'Eliud',
  'Faraja',
  'Gathoni',
  'Halima',
  'Idi',
  'Jelimo',
  'Kamau',
  'Lulu',
  'Mwajuma',
  'Njeri',
  'Omari',
  'Pendo',
  'Qadir',
  'Rehema',
  'Salim',
  'Tatu',
  'Uhuru',
  'Vera',
  'Wekesa',
  'Yusuf',
  'Zuri',
  'Achieng',
  'Bahati',
  'Cheptoo',
  'Dennis',
  'Esther',
  'Farida',
  'Gideon',
  'Hawa',
  'Ismail',
  'Joyce',
  'Kiptoo',
  'Lilian',
  'Mohamed',
  'Naliaka',
  'Ouma',
  'Prisca',
  'Rashid',
  'Sofia',
  'Tabitha',
  'Umi',
  'Victor',
  'Wairimu',
  'Xavier',
  'Yvonne',
  'Zablon',
  'Asha',
  'Boaz',
  'Caro',
  'Daudi',
  'Elsa',
  'Fidel',
  'Grace',
  'Hassan',
  'Irene',
  'Jabali',
  'Kendi',
  'Lemayian',
  'Mercy',
  'Nuru',
  'Otieno',
  'Priscah',
  'Rose',
  'Said',
];

const RATES: Record<StallType, [number, number, number]> = {
  mat: [30, 150, 520],
  table: [60, 300, 1000],
  stall: [100, 500, 1700],
  kiosk: [150, 750, 2600],
};

interface MarketPlan {
  code: string;
  name: string;
  days: number[];
  sections: { code: string; name: string; stalls: number; types: StallType[] }[];
}

const MARKETS: MarketPlan[] = [
  {
    code: 'SKU',
    name: 'Soko Kuu',
    days: [0, 1, 2, 3, 4, 5, 6],
    sections: [
      { code: 'A', name: 'Vegetables and fruit', stalls: 14, types: ['mat', 'table'] },
      { code: 'B', name: 'Clothes and shoes', stalls: 12, types: ['table', 'stall'] },
      { code: 'C', name: 'Hardware and kiosks', stalls: 10, types: ['stall', 'kiosk'] },
    ],
  },
  {
    code: 'KVL',
    name: 'Kivuli Open-air',
    days: [0, 1, 2, 3, 4, 5],
    sections: [
      { code: 'A', name: 'Grains and cereals', stalls: 10, types: ['mat', 'table'] },
      { code: 'B', name: 'Household goods', stalls: 8, types: ['table', 'stall'] },
    ],
  },
  {
    code: 'DRM',
    name: 'Daraja Mbili',
    days: [1, 3, 5],
    sections: [
      { code: 'A', name: 'Fresh produce', stalls: 8, types: ['mat', 'table'] },
      { code: 'B', name: 'Livestock feed', stalls: 6, types: ['table', 'stall'] },
    ],
  },
];

/** A small deterministic generator, so the demo and the tests see the same history. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export async function seedDemo(db: Db, opts: SeedOptions): Promise<void> {
  const keys = await deriveKeys(opts.config);
  const today = nairobiDate(opts.now);
  let t = startOfNairobiDay(addDays(today, -HISTORY_DAYS)) + 7 * 3_600_000;
  const clock = () => t;
  const at = (date: string, hour: number, minute = 0) => {
    t = Math.min(
      startOfNairobiDay(date) + (hour * 60 + minute) * 60_000,
      date === today ? opts.now : Number.MAX_SAFE_INTEGER,
    );
  };
  const rand = rng(20_260_328);

  const user = (username: string, name: string, role: string) =>
    insert(
      db,
      'INSERT INTO users (username, name, role, pin_hash, created_at) VALUES (?,?,?,?,?)',
      username,
      name,
      role,
      opts.pinHash,
      t,
    );
  const ids = {
    baraka: user('baraka', 'Baraka', 'officer'),
    imani: user('imani', 'Imani', 'auditor'),
    zawadi: user('zawadi', 'Zawadi', 'supervisor'),
    neema: user('neema', 'Neema', 'collector'),
    juma: user('juma', 'Juma', 'collector'),
    kwame: user('kwame', 'Kwame', 'collector'),
    sara: user('sara', 'Sara', 'collector'),
  };
  const ctxFor = (actor: Actor): Ctx => ({ db, now: clock, actor, requestId: 'seed', keys });
  const officer = ctxFor({ id: ids.baraka, name: 'Baraka', role: 'officer', marketIds: [] });

  const marketIds: Record<string, number> = {};
  let nameIx = 0;
  let phoneIx = 100;
  for (const m of MARKETS)
    marketIds[m.code] = addMarket(officer, {
      code: m.code,
      name: m.name,
      tradingDays: tradingMask(m.days),
    });
  const allMarkets = Object.values(marketIds);
  officer.actor.marketIds = allMarkets;
  insert(
    db,
    'INSERT INTO counties (id, name, note) VALUES (1, ?, ?)',
    'Mfano County (invented)',
    'An invented county for this demo. Not a real county, and not any county’s fees.',
  );
  for (const [uid, code] of [
    [ids.neema, 'SKU'],
    [ids.juma, 'SKU'],
    [ids.kwame, 'KVL'],
    [ids.sara, 'DRM'],
  ] as const)
    insert(
      db,
      'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)',
      uid,
      marketIds[code] as number,
    );
  for (const code of Object.keys(marketIds))
    insert(
      db,
      'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)',
      ids.zawadi,
      marketIds[code] as number,
    );

  for (const m of MARKETS) {
    const marketId = marketIds[m.code] as number;
    for (const section of m.sections) addSection(officer, marketId, section.code, section.name);
    for (const type of Object.keys(RATES) as StallType[]) {
      const [d, w, mo] = RATES[type];
      addSchedule(officer, {
        marketId,
        stallType: type,
        effectiveFrom: '2025-01-01',
        dailyKes: d,
        weeklyKes: w,
        monthlyKes: mo,
      });
    }
    for (const section of m.sections)
      for (let i = 1; i <= section.stalls; i += 1) {
        const type = section.types[(i + nameIx) % section.types.length] as StallType;
        phoneIx += 1;
        await addStall(officer, {
          marketId,
          no: `${section.code}${i}`,
          stallType: type,
          trader: {
            firstName: FIRST_NAMES[nameIx % FIRST_NAMES.length] as string,
            phone: `0700000${String(phoneIx).padStart(3, '0')}`,
          },
        });
        nameIx += 1;
      }
    await opts.yieldToMain?.();
  }
  // A fee change that starts in three days, so the set-up page shows an effective-dated schedule.
  addSchedule(officer, {
    marketId: marketIds['SKU'] as number,
    stallType: 'mat',
    effectiveFrom: addDays(today, 3),
    dailyKes: 40,
    weeklyKes: 200,
    monthlyKes: 700,
  });

  const collectorOf = (code: string, section: string) =>
    code === 'SKU'
      ? section === 'C'
        ? ids.juma
        : ids.neema
      : code === 'KVL'
        ? ids.kwame
        : ids.sara;
  const names = new Map<number, string>([
    [ids.neema, 'Neema'],
    [ids.juma, 'Juma'],
    [ids.kwame, 'Kwame'],
    [ids.sara, 'Sara'],
  ]);
  const collectorActor = (uid: number, code: string): Actor => ({
    id: uid,
    name: names.get(uid) ?? 'Collector',
    role: 'collector',
    marketIds: [marketIds[code] as number],
  });
  const supervisor = ctxFor({
    id: ids.zawadi,
    name: 'Zawadi',
    role: 'supervisor',
    marketIds: allMarkets,
  });
  let receiptSeq = 100_000;

  const payDay = (
    code: string,
    date: string,
    o: { rate: number; weeklyChance: number; only?: (no: string) => boolean },
  ) => {
    const marketId = marketIds[code] as number;
    const market = getMarket(db, marketId);
    if (!isMarketDay(calendarFor(db, market), date)) return;
    let minute = 0;
    for (const stall of stallsOf(db, marketId)) {
      if (o.only && !o.only(stall.no)) continue;
      if (rand() > o.rate) continue;
      const uid = collectorOf(code, stall.sectionCode);
      const ctx = ctxFor(collectorActor(uid, code));
      const kind = rand() < o.weeklyChance && stall.stallType !== 'mat' ? 'week' : 'day';
      const { plan, block } = planCharge(db, market, stall, kind, date);
      if (block) continue;
      at(date, 7, 30 + Math.floor(minute / 2));
      minute += 1;
      const prompt = rand() < 0.38;
      receiptSeq += 1;
      recordFee(ctx, {
        stallId: stall.id,
        kind,
        channel: prompt ? 'prompt' : 'cash',
        sourceRef: prompt ? `gw:seed:${receiptSeq}` : `cash:seed:${receiptSeq}`,
        mode: 'taken',
        collectorId: uid,
        ...(prompt
          ? {
              amountKes: plan.amountKes,
              mpesaReceipt: `SD${String(receiptSeq).padStart(8, '0')}`,
              payerMasked: '2547****000',
            }
          : {}),
      });
    }
  };

  const signOff = (code: string, date: string) => {
    const marketId = marketIds[code] as number;
    for (const { collector_id } of all<{ collector_id: number }>(
      db,
      'SELECT DISTINCT collector_id FROM payments WHERE market_id = ? AND biz_date = ? AND collector_id IS NOT NULL',
      marketId,
      date,
    )) {
      at(date, 17, 5);
      const ctx = ctxFor(collectorActor(collector_id, code));
      ensureRound(ctx, marketId);
      acknowledgeRound(ctx, marketId);
    }
  };

  const bank = (code: string, date: string) => {
    const marketId = marketIds[code] as number;
    at(addDays(date, 1), 8, 40);
    for (const row of cashRows(db, marketId).filter(
      (r) => r.forDate === date && r.outstandingKes > 0,
    )) {
      const short =
        row.collectorId === ids.juma && Number(date.slice(8)) % 3 === 0
          ? Math.min(50, row.outstandingKes)
          : 0;
      recordBanking(supervisor, {
        marketId,
        collectorId: row.collectorId,
        forDate: date,
        bankedKes: row.outstandingKes - short,
        slipRef: `${code}${date.replaceAll('-', '').slice(2)}${row.collectorId}`,
        reason: short ? 'Change given to traders out of the cash float' : '',
      });
    }
  };

  const rainDay = addDays(today, -4);
  for (let i = HISTORY_DAYS; i >= 1; i -= 1) {
    const date = addDays(today, -i);
    for (const m of MARKETS) {
      const marketId = marketIds[m.code] as number;
      const dayRate = m.code === 'SKU' ? 0.8 : m.code === 'KVL' ? 0.72 : 0.64;
      payDay(m.code, date, {
        rate: dayRate,
        weeklyChance: new Date(`${date}T00:00:00Z`).getUTCDay() === 1 ? 0.2 : 0.02,
      });
      // The market is closed by rain at noon in one section of Kivuli: unpaid stalls owe nothing, early payers are queued for refund.
      if (m.code === 'KVL' && date === rainDay) {
        at(date, 12, 0);
        const sectionB =
          get<{ id: number }>(
            db,
            "SELECT id FROM sections WHERE market_id = ? AND code = 'B'",
            marketId,
          )?.id ?? null;
        addWaiver(officer, {
          marketId,
          sectionId: sectionB,
          date,
          reason: 'Section B closed by heavy rain at noon',
        });
      }
    }
    // Yesterday in Soko Kuu has a stall that was paid twice (cash taken for a stall already paid by prompt) and a late
    // success from the gateway: the two things an officer sees first in the exceptions queue.
    if (i === 1) {
      const skuId = marketIds['SKU'] as number;
      const stall = stallsOf(db, skuId).find((s) => s.no === 'A3');
      if (stall) {
        at(date, 10, 5);
        const ctx = ctxFor(collectorActor(ids.neema, 'SKU'));
        if (
          !get(
            db,
            `SELECT id FROM coverage WHERE stall_id = ? AND date = ? AND released_at IS NULL`,
            stall.id,
            date,
          )
        )
          recordFee(ctx, {
            stallId: stall.id,
            kind: 'day',
            channel: 'prompt',
            sourceRef: 'gw:seed:a3-first',
            mode: 'taken',
            amountKes: 60,
            mpesaReceipt: 'SD90000001',
            collectorId: ids.neema,
          });
        recordFee(ctx, {
          stallId: stall.id,
          kind: 'day',
          channel: 'cash',
          sourceRef: 'cash:seed:a3-second',
          mode: 'taken',
          collectorId: ids.neema,
        });
      }
      const gw = createSimulator({ now: clock });
      const ctx = ctxFor(collectorActor(ids.neema, 'SKU'));
      const target = stallsOf(db, skuId).find(
        (s) =>
          !get(
            db,
            'SELECT id FROM coverage WHERE stall_id = ? AND date = ? AND released_at IS NULL',
            s.id,
            date,
          ),
      );
      if (target) {
        at(date, 14, 0);
        const v = await createPayRequest(ctx, { simulator: gw }, true, {
          stallId: target.id,
          kind: 'day',
          phone: '0700000199',
          provider: 'simulator',
          scenario: 'late_success',
          idempotencyKey: 'seed-late-success-0001',
          source: 'collector',
        });
        t += 95_000;
        await refreshPayRequest(ctx, { simulator: gw }, v.id);
        t += 20_000;
        await refreshPayRequest(ctx, { simulator: gw }, v.id);
      }
    }
    for (const m of MARKETS) signOff(m.code, date);
    if (i >= 2) {
      for (const m of MARKETS) {
        bank(m.code, date);
        at(date, 18, 30);
        const marketId = marketIds[m.code] as number;
        if (isMarketDay(calendarFor(db, getMarket(db, marketId)), date))
          closeDay(supervisor, { marketId, date });
      }
    }
    await opts.yieldToMain?.();
  }

  // Today: the round is under way in Soko Kuu and Kivuli, so the demo opens with paid and unpaid stalls.
  at(today, 6, 0);
  // Two of the three payments queued by the rain are refunded; one is left for the demo.
  const waiverItems = listExceptions(officer).filter((e) => e.kind === 'waiver_paid');
  for (const e of waiverItems.slice(0, Math.max(0, waiverItems.length - 1)))
    resolveException(officer, e.id, {
      resolution: 'refund',
      note: 'Refunded: the section closed for rain',
    });
  const sku = marketIds['SKU'] as number;
  const skuStalls = stallsOf(db, sku);
  const exempt = skuStalls.find(
    (s) =>
      s.sectionCode === 'C' &&
      !get(
        db,
        'SELECT id FROM coverage WHERE stall_id = ? AND released_at IS NULL AND date >= ?',
        s.id,
        today,
      ),
  );
  if (exempt)
    addExemption(officer, {
      stallId: exempt.id,
      fromDate: today,
      toDate: addDays(today, 29),
      reason: 'County nursery stall, cleared by the revenue officer',
    });
  payDay('SKU', today, {
    rate: 0.34,
    weeklyChance: 0,
    only: (no) => !['A1', 'A2', 'A5', 'B1'].includes(no),
  });
  payDay('KVL', today, { rate: 0.3, weeklyChance: 0 });
  payDay('DRM', today, { rate: 0.3, weeklyChance: 0 });
  const flagged = skuStalls.find((s) => s.no === 'C9');
  if (flagged) {
    at(today, 9, 30);
    flagStall(
      ctxFor(collectorActor(ids.juma, 'SKU')),
      flagged.id,
      'Shut for over a week, neighbours say the trader has left',
    );
  }
  // A trader reports a problem with a receipt from two days ago: paid for B2 but the receipt says A5.
  const disputed = get<{ id: number }>(
    db,
    `SELECT r.id FROM receipts r JOIN stalls s ON s.id = r.stall_id JOIN payments p ON p.id = r.payment_id WHERE s.no = 'A5' AND s.market_id = ? AND p.biz_date = ? LIMIT 1`,
    sku,
    addDays(today, -2),
  );
  if (disputed) {
    at(today, 8, 15);
    raiseDispute(
      { db, now: clock, actor: PUBLIC_ACTOR, requestId: 'seed', keys },
      disputed.id,
      'I paid for stall B2 but the receipt shows A5',
    );
  }
  t = opts.now;
}
