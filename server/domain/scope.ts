import { forbidden } from '../lib/errors.ts';
import type { Ctx } from './context.ts';

/** A collector or supervisor works only in their assigned markets; this is checked on every market-scoped call. */
export function assertMarket(ctx: Ctx, marketId: number): void {
  if (!ctx.actor.marketIds.includes(marketId))
    throw forbidden('That market is not assigned to you.');
}
