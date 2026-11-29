import { get, run } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { tooMany } from './errors.ts';

/**
 * A fixed-window counter kept in the database: `hit` adds one to a bucket and refuses once the window's limit is
 * passed. The key is whatever the caller trusts to tell clients apart: a deployment behind a proxy keys it by the
 * connecting address; the demo, which has one visitor per browser, by a random id the page makes for itself.
 */
export function hit(
  db: Db,
  now: number,
  bucket: string,
  limit: number,
  windowMs: number,
  message: string,
): void {
  const start = Math.floor(now / windowMs) * windowMs;
  run(db, 'DELETE FROM rate_limits WHERE window_start < ?', now - 24 * 3_600_000);
  const row = get<{ hits: number }>(
    db,
    'SELECT hits FROM rate_limits WHERE bucket = ? AND window_start = ?',
    bucket,
    start,
  );
  const hits = (row?.hits ?? 0) + 1;
  run(
    db,
    `INSERT INTO rate_limits (bucket, window_start, hits) VALUES (?,?,?)
     ON CONFLICT(bucket, window_start) DO UPDATE SET hits = excluded.hits`,
    bucket,
    start,
    hits,
  );
  if (hits > limit) throw tooMany(message, Math.max(1, Math.ceil((start + windowMs - now) / 1000)));
}
