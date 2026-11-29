import {
  expectedKes,
  isMarketDay,
  ratePercent,
  STALL_TYPE_LABEL,
  stallDayState,
} from '../../shared/fees.ts';
import {
  addDays,
  firstOfPeriod,
  lastOfPeriod,
  nairobiDate,
  periodOf,
  startOfWeek,
} from '../../shared/time.ts';
import { all, get } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { notFound, unprocessable } from '../lib/errors.ts';
import { cashAwaiting, listVariances, type CashAwaiting, type VarianceRow } from './banking.ts';
import type { Ctx } from './context.ts';
import { openExceptionCount } from './exceptions.ts';
import { dailyFee, getMarket, loadFacts, stallDay, type MarketRow } from './register.ts';
import { assertMarket } from './scope.ts';

export interface SectionFigures {
  code: string;
  name: string;
  expectedKes: number;
  collectedKes: number;
  ratePercent: number;
  /** Stall-days that were chargeable and unpaid. */
  unpaidStallDays: number;
  stalls: number;
}

export interface CollectorFigures {
  collectorId: number;
  name: string;
  cashKes: number;
  promptKes: number;
  creditKes: number;
  totalKes: number;
  count: number;
}

export interface UnpaidStall {
  stallId: number;
  no: string;
  section: string;
  typeLabel: string;
  trader: string | null;
  feeKes: number;
  pending: boolean;
}

export interface DayFigures {
  date: string;
  marketDay: boolean;
  closed: boolean;
  expectedKes: number;
  collectedKes: number;
  refundsKes: number;
  netKes: number;
  ratePercent: number;
  byChannel: { prompt: number; cash: number; credit: number };
  counts: {
    chargeable: number;
    paid: number;
    unpaid: number;
    exempt: number;
    waived: number;
    inactive: number;
  };
  sections: SectionFigures[];
  byCollector: CollectorFigures[];
  unpaid: UnpaidStall[];
}

interface Snapshot {
  figures: DayFigures;
  exceptionsOpen: number;
  cash: {
    collectorId: number;
    name: string;
    collectedKes: number;
    bankedKes: number;
    shortageKes: number;
  }[];
  closedByName: string;
}

/**
 * Live figures for each date in a range. A closed day is read from the snapshot taken when it was closed, so a
 * report that has been printed and signed does not change when something is refunded later.
 */
export function figuresForRange(
  db: Db,
  market: MarketRow,
  from: string,
  to: string,
  today: string,
): Map<string, DayFigures> {
  const result = new Map<string, DayFigures>();
  const closed = new Map<string, DayFigures>();
  for (const r of all<{ key: string; snapshot: string }>(
    db,
    `SELECT key, snapshot FROM periods WHERE market_id = ? AND kind = 'day' AND key BETWEEN ? AND ?`,
    market.id,
    from,
    to,
  )) {
    const snap = JSON.parse(r.snapshot) as Partial<Snapshot>;
    if (snap.figures) closed.set(r.key, { ...snap.figures, closed: true });
  }
  const facts = loadFacts(db, market, from, to);
  const names = new Map(
    all<{ id: number; name: string }>(db, 'SELECT id, name FROM users').map((u) => [u.id, u.name]),
  );
  const revenue = all<{
    d: string;
    channel: string;
    collector_id: number | null;
    amount: number;
    n: number;
  }>(
    db,
    `SELECT e.biz_date AS d, e.channel, e.collector_id, SUM(l.amount_kes) AS amount, COUNT(*) AS n
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.market_id = ? AND e.biz_date BETWEEN ? AND ? AND l.account = '4100' AND l.side = 'C'
      GROUP BY e.biz_date, e.channel, e.collector_id`,
    market.id,
    from,
    to,
  );
  const refunds = new Map(
    all<{ d: string; amount: number }>(
      db,
      `SELECT e.biz_date AS d, SUM(l.amount_kes) AS amount FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
        WHERE e.market_id = ? AND e.biz_date BETWEEN ? AND ? AND l.account = '5100' AND l.side = 'D' GROUP BY e.biz_date`,
      market.id,
      from,
      to,
    ).map((r) => [r.d, r.amount]),
  );
  const bySection = all<{ d: string; section_id: number; amount: number }>(
    db,
    `SELECT p.biz_date AS d, s.section_id, SUM(p.amount_kes) AS amount
       FROM payments p JOIN receipts r ON r.id = (SELECT MAX(id) FROM receipts WHERE payment_id = p.id)
       JOIN stalls s ON s.id = r.stall_id
      WHERE p.market_id = ? AND p.biz_date BETWEEN ? AND ? AND p.is_test = 0 GROUP BY p.biz_date, s.section_id`,
    market.id,
    from,
    to,
  );
  const sections = all<{ id: number; code: string; name: string }>(
    db,
    'SELECT id, code, name FROM sections WHERE market_id = ? ORDER BY code',
    market.id,
  );

  for (let date = from; date <= to; date = addDays(date, 1)) {
    const frozen = closed.get(date);
    if (frozen) {
      result.set(date, frozen);
      continue;
    }
    const counts = { chargeable: 0, paid: 0, unpaid: 0, exempt: 0, waived: 0, inactive: 0 };
    const sec = new Map(
      sections.map((s) => [s.id, { ...s, expected: 0, collected: 0, unpaid: 0, stalls: 0 }]),
    );
    const unpaid: UnpaidStall[] = [];
    let expected = 0;
    const marketDay = isMarketDay(facts.cal, date);
    for (const stall of facts.stalls) {
      const day = stallDay(facts, stall, date);
      const state = stallDayState(day, date);
      if (state === 'closed') continue;
      const e = expectedKes(day, date);
      expected += e;
      const row = sec.get(stall.sectionId);
      if (state === 'paid' || state === 'unpaid') counts.chargeable += 1;
      if (state === 'paid') counts.paid += 1;
      if (state === 'exempt') counts.exempt += 1;
      if (state === 'waived') counts.waived += 1;
      if (state === 'inactive') counts.inactive += 1;
      if (row) {
        row.expected += e;
        if (state === 'paid' || state === 'unpaid') row.stalls += 1;
      }
      if (state === 'unpaid') {
        counts.unpaid += 1;
        if (row) row.unpaid += 1;
        unpaid.push({
          stallId: stall.id,
          no: stall.no,
          section: stall.sectionName,
          typeLabel: STALL_TYPE_LABEL[stall.stallType],
          trader: stall.traderName,
          feeKes: dailyFee(facts, stall, date),
          pending: facts.inflight.has(stall.id) && date === today,
        });
      }
    }
    for (const s of bySection.filter((x) => x.d === date)) {
      const row = sec.get(s.section_id);
      if (row) row.collected += s.amount;
    }
    const byChannel = { prompt: 0, cash: 0, credit: 0 };
    const collectors = new Map<number, CollectorFigures>();
    for (const r of revenue.filter((x) => x.d === date)) {
      if (r.channel === 'prompt' || r.channel === 'cash' || r.channel === 'credit')
        byChannel[r.channel] += r.amount;
      if (r.collector_id !== null) {
        const c = collectors.get(r.collector_id) ?? {
          collectorId: r.collector_id,
          name: names.get(r.collector_id) ?? 'Collector',
          cashKes: 0,
          promptKes: 0,
          creditKes: 0,
          totalKes: 0,
          count: 0,
        };
        if (r.channel === 'cash') c.cashKes += r.amount;
        else if (r.channel === 'prompt') c.promptKes += r.amount;
        else c.creditKes += r.amount;
        c.totalKes += r.amount;
        c.count += r.n;
        collectors.set(r.collector_id, c);
      }
    }
    const collected = byChannel.prompt + byChannel.cash + byChannel.credit;
    const refunded = refunds.get(date) ?? 0;
    const net = collected - refunded;
    result.set(date, {
      date,
      marketDay,
      closed: false,
      expectedKes: expected,
      collectedKes: collected,
      refundsKes: refunded,
      netKes: net,
      ratePercent: ratePercent(Math.max(0, net), expected),
      byChannel,
      counts,
      sections: [...sec.values()].map((s) => ({
        code: s.code,
        name: s.name,
        expectedKes: s.expected,
        collectedKes: s.collected,
        ratePercent: ratePercent(s.collected, s.expected),
        unpaidStallDays: s.unpaid,
        stalls: s.stalls,
      })),
      byCollector: [...collectors.values()].sort((a, b) => b.totalKes - a.totalKes),
      unpaid,
    });
  }
  return result;
}

export type DashboardView = 'day' | 'week' | 'month';

export interface Dashboard {
  view: DashboardView;
  date: string;
  from: string;
  to: string;
  today: string;
  markets: { id: number; code: string; name: string }[];
  market: { id: number; code: string; name: string };
  totals: {
    expectedKes: number;
    collectedKes: number;
    refundsKes: number;
    netKes: number;
    ratePercent: number;
    byChannel: { prompt: number; cash: number; credit: number };
  };
  days: {
    date: string;
    marketDay: boolean;
    closed: boolean;
    expectedKes: number;
    collectedKes: number;
    ratePercent: number;
  }[];
  sections: SectionFigures[];
  byCollector: CollectorFigures[];
  /** Unpaid stalls for the chosen day (empty for a week or month, where the number of unpaid stall-days is in `sections`). */
  unpaid: UnpaidStall[];
  counts: DayFigures['counts'];
  cash: CashAwaiting;
  variances: VarianceRow[];
  exceptionsOpen: number;
  dayClosed: boolean;
  monthClosed: boolean;
}

export function rangeOf(view: DashboardView, date: string): { from: string; to: string } {
  if (view === 'day') return { from: date, to: date };
  if (view === 'week') return { from: startOfWeek(date), to: addDays(startOfWeek(date), 6) };
  return { from: firstOfPeriod(periodOf(date)), to: lastOfPeriod(periodOf(date)) };
}

/** Expected against collected for one market over a day, a week or a month, with the people and sections behind the numbers. */
export function dashboard(
  ctx: Ctx,
  input: { marketId: number; view: DashboardView; date: string },
): Dashboard {
  if (!['day', 'week', 'month'].includes(input.view))
    throw unprocessable('Choose day, week or month.', 'view');
  assertMarket(ctx, input.marketId);
  const market = getMarket(ctx.db, input.marketId);
  const { from, to } = rangeOf(input.view, input.date);
  const figs = figuresForRange(ctx.db, market, from, to, nairobiDate(ctx.now()));
  const days = [...figs.values()];
  const sum = (f: (d: DayFigures) => number) => days.reduce((a, d) => a + f(d), 0);
  const expected = sum((d) => d.expectedKes);
  const net = sum((d) => d.netKes);
  const merge = new Map<number, CollectorFigures>();
  for (const d of days)
    for (const c of d.byCollector) {
      const m = merge.get(c.collectorId) ?? {
        ...c,
        cashKes: 0,
        promptKes: 0,
        creditKes: 0,
        totalKes: 0,
        count: 0,
      };
      m.cashKes += c.cashKes;
      m.promptKes += c.promptKes;
      m.creditKes += c.creditKes;
      m.totalKes += c.totalKes;
      m.count += c.count;
      merge.set(c.collectorId, m);
    }
  const secMerge = new Map<string, SectionFigures>();
  for (const d of days)
    for (const s of d.sections) {
      const m = secMerge.get(s.code) ?? {
        ...s,
        expectedKes: 0,
        collectedKes: 0,
        unpaidStallDays: 0,
      };
      m.expectedKes += s.expectedKes;
      m.collectedKes += s.collectedKes;
      m.unpaidStallDays += s.unpaidStallDays;
      m.stalls = Math.max(m.stalls, s.stalls);
      secMerge.set(s.code, m);
    }
  const pick = input.view === 'day' ? (days[0] as DayFigures) : null;
  const counts = pick?.counts ?? {
    chargeable: Math.max(...days.map((d) => d.counts.chargeable), 0),
    paid: sum((d) => d.counts.paid),
    unpaid: sum((d) => d.counts.unpaid),
    exempt: 0,
    waived: sum((d) => d.counts.waived),
    inactive: 0,
  };
  return {
    view: input.view,
    date: input.date,
    from,
    to,
    today: nairobiDate(ctx.now()),
    markets: ctx.actor.marketIds.map((id) => {
      const m = getMarket(ctx.db, id);
      return { id: m.id, code: m.code, name: m.name };
    }),
    market: { id: market.id, code: market.code, name: market.name },
    totals: {
      expectedKes: expected,
      collectedKes: sum((d) => d.collectedKes),
      refundsKes: sum((d) => d.refundsKes),
      netKes: net,
      ratePercent: ratePercent(Math.max(0, net), expected),
      byChannel: {
        prompt: sum((d) => d.byChannel.prompt),
        cash: sum((d) => d.byChannel.cash),
        credit: sum((d) => d.byChannel.credit),
      },
    },
    days: days.map((d) => ({
      date: d.date,
      marketDay: d.marketDay,
      closed: d.closed,
      expectedKes: d.expectedKes,
      collectedKes: d.netKes,
      ratePercent: d.ratePercent,
    })),
    sections: [...secMerge.values()].map((s) => ({
      ...s,
      ratePercent: ratePercent(s.collectedKes, s.expectedKes),
    })),
    byCollector: [...merge.values()].sort((a, b) => b.totalKes - a.totalKes),
    unpaid: pick?.unpaid ?? [],
    counts,
    cash: cashAwaiting(ctx.db, market.id),
    variances: listVariances(ctx.db, market.id, from, to),
    exceptionsOpen: openExceptionCount(ctx, market.id),
    dayClosed: input.view === 'day' && !!pick?.closed,
    monthClosed: !!get(
      ctx.db,
      `SELECT id FROM periods WHERE market_id = ? AND kind = 'month' AND key = ?`,
      market.id,
      periodOf(input.date),
    ),
  };
}

export function reportSnapshot(
  ctx: Ctx,
  marketId: number,
  kind: 'day' | 'month',
  key: string,
): { snapshot: unknown; closedAt: number; closedBy: string | null; overrideNote: string } {
  assertMarket(ctx, marketId);
  const row = get<{
    snapshot: string;
    closed_at: number;
    closed_by: number | null;
    override_note: string;
  }>(
    ctx.db,
    'SELECT snapshot, closed_at, closed_by, override_note FROM periods WHERE market_id = ? AND kind = ? AND key = ?',
    marketId,
    kind,
    key,
  );
  if (!row) throw notFound('That report has not been closed yet.');
  const by = row.closed_by
    ? (get<{ name: string }>(ctx.db, 'SELECT name FROM users WHERE id = ?', row.closed_by)?.name ??
      null)
    : null;
  return {
    snapshot: JSON.parse(row.snapshot),
    closedAt: row.closed_at,
    closedBy: by,
    overrideNote: row.override_note,
  };
}
