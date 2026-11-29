import { isMarketDay } from '../../shared/fees.ts';
import { addDays, formatDate, lastOfPeriod, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, scalar, tx } from '../db/core.ts';
import { conflict, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { cashRows } from './banking.ts';
import type { Ctx } from './context.ts';
import { openExceptionCount } from './exceptions.ts';
import { calendarFor, getMarket } from './register.ts';
import { figuresForRange, type DayFigures } from './reports.ts';
import { roundsOpenOn } from './rounds.ts';
import { assertMarket } from './scope.ts';

export interface CloseResult {
  kind: 'day' | 'month';
  key: string;
  closedAt: number;
}

/**
 * Freeze a market day. It needs a trading day that has started, no prompt still waiting, and every collector's
 * round signed off (or a written reason, kept with the report, for each one that was not). The day's figures are
 * stored as they stand, so a printed report does not change later; from then on no new fee can be recorded for the
 * day, and money that arrives late is held for an officer instead.
 */
export function closeDay(
  ctx: Ctx,
  input: { marketId: number; date: string; overrideNote?: string },
): CloseResult {
  assertMarket(ctx, input.marketId);
  return tx(ctx.db, () => {
    const market = getMarket(ctx.db, input.marketId);
    const today = nairobiDate(ctx.now());
    if (input.date > today)
      throw unprocessable('A day cannot be closed before it has started.', 'date');
    if (
      get(
        ctx.db,
        `SELECT id FROM periods WHERE market_id = ? AND kind = 'day' AND key = ?`,
        market.id,
        input.date,
      )
    )
      throw conflict(`${formatDate(input.date)} is already closed.`, 'already_closed');
    if (!isMarketDay(calendarFor(ctx.db, market), input.date))
      throw unprocessable(
        'The market was not trading on that day, so there is nothing to close.',
        'date',
      );
    const waiting = scalar<number>(
      ctx.db,
      `SELECT COUNT(*) FROM payment_requests WHERE market_id = ? AND biz_date = ? AND status IN ('creating','pending')`,
      [market.id, input.date],
      0,
    );
    if (waiting > 0)
      throw conflict(
        `${waiting} prompt${waiting === 1 ? ' is' : 's are'} still waiting for an answer. Wait for ${waiting === 1 ? 'it' : 'them'}, or have the collector cancel, before closing the day.`,
        'prompts_waiting',
      );
    const open = roundsOpenOn(ctx.db, market.id, input.date);
    const note = (input.overrideNote ?? '').trim();
    if (open.length > 0 && note.length < 3)
      throw conflict(
        `${open.map((o) => o.name).join(', ')} ${open.length === 1 ? 'has' : 'have'} not signed off. Ask for the sign-off, or write why the day is closed without it.`,
        'rounds_open',
      );
    const figures = figuresForRange(ctx.db, market, input.date, input.date, today).get(
      input.date,
    ) as DayFigures;
    const cash = cashRows(ctx.db, market.id)
      .filter((r) => r.forDate === input.date)
      .map((r) => ({
        collectorId: r.collectorId,
        name: r.collectorName,
        collectedKes: r.collectedKes,
        bankedKes: r.accountedKes,
        shortageKes: r.outstandingKes,
      }));
    const snapshot = {
      figures: { ...figures, closed: true },
      exceptionsOpen: openExceptionCount(ctx, market.id),
      cash,
      closedByName: ctx.actor.name,
      unsignedRounds: open.map((o) => o.name),
    };
    insert(
      ctx.db,
      `INSERT INTO periods (market_id, kind, key, closed_at, closed_by, override_note, snapshot) VALUES (?,?,?,?,?,?,?)`,
      market.id,
      'day',
      input.date,
      ctx.now(),
      ctx.actor.id,
      open.length > 0 ? note : '',
      JSON.stringify(snapshot),
    );
    audit(ctx, 'day.close', 'market_day', `${market.code}:${input.date}`, {
      expected: figures.expectedKes,
      net: figures.netKes,
      override: open.length > 0,
    });
    return { kind: 'day', key: input.date, closedAt: ctx.now() };
  });
}

/** Freeze a month once it has ended and every trading day in it has been closed. */
export function closeMonth(ctx: Ctx, input: { marketId: number; period: string }): CloseResult {
  assertMarket(ctx, input.marketId);
  return tx(ctx.db, () => {
    const market = getMarket(ctx.db, input.marketId);
    const today = nairobiDate(ctx.now());
    const last = lastOfPeriod(input.period);
    if (last >= today)
      throw unprocessable('A month can be closed only after it has ended.', 'period');
    if (
      get(
        ctx.db,
        `SELECT id FROM periods WHERE market_id = ? AND kind = 'month' AND key = ?`,
        market.id,
        input.period,
      )
    )
      throw conflict('That month is already closed.', 'already_closed');
    const cal = calendarFor(ctx.db, market);
    const closed = new Set(
      all<{ key: string }>(
        ctx.db,
        `SELECT key FROM periods WHERE market_id = ? AND kind = 'day' AND key LIKE ?`,
        market.id,
        `${input.period}-%`,
      ).map((r) => r.key),
    );
    const missing: string[] = [];
    for (let d = `${input.period}-01`; d <= last; d = addDays(d, 1))
      if (isMarketDay(cal, d) && !closed.has(d)) missing.push(d);
    if (missing.length > 0)
      throw conflict(
        `${missing.length} trading day${missing.length === 1 ? '' : 's'} in that month ${missing.length === 1 ? 'is' : 'are'} not closed yet, starting with ${formatDate(missing[0] as string)}.`,
        'days_open',
      );
    const days = [...figuresForRange(ctx.db, market, `${input.period}-01`, last, today).values()];
    const sum = (f: (d: DayFigures) => number) => days.reduce((a, d) => a + f(d), 0);
    const snapshot = {
      period: input.period,
      expectedKes: sum((d) => d.expectedKes),
      collectedKes: sum((d) => d.collectedKes),
      refundsKes: sum((d) => d.refundsKes),
      netKes: sum((d) => d.netKes),
      days: days
        .filter((d) => d.marketDay)
        .map((d) => ({ date: d.date, expectedKes: d.expectedKes, netKes: d.netKes })),
      closedByName: ctx.actor.name,
    };
    insert(
      ctx.db,
      `INSERT INTO periods (market_id, kind, key, closed_at, closed_by, snapshot) VALUES (?,?,?,?,?,?)`,
      market.id,
      'month',
      input.period,
      ctx.now(),
      ctx.actor.id,
      JSON.stringify(snapshot),
    );
    audit(ctx, 'month.close', 'market_month', `${market.code}:${input.period}`, {
      net: snapshot.netKes,
    });
    return { kind: 'month', key: input.period, closedAt: ctx.now() };
  });
}
