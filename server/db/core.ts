/**
 * The small slice of a SQLite handle the server depends on. Node's `node:sqlite` DatabaseSync
 * satisfies it as is (tests, a future Node server); `sqljs.ts` adapts sql.js (SQLite compiled to
 * WebAssembly) for the in-browser demo. Nothing here imports a Node module.
 */
export type SqlValue = string | number | null;

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface Statement {
  all(...params: SqlValue[]): unknown[];
  get(...params: SqlValue[]): unknown;
  run(...params: SqlValue[]): RunResult;
}

export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  readonly isTransaction: boolean;
}

/** Run `fn` in a transaction. Nested calls join the outer one. `fn` must not await. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function all<T>(db: Db, sql: string, ...params: SqlValue[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}
export function get<T>(db: Db, sql: string, ...params: SqlValue[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}
export function run(db: Db, sql: string, ...params: SqlValue[]) {
  return db.prepare(sql).run(...params);
}
/** Insert and return the new row id as a number. */
export function insert(db: Db, sql: string, ...params: SqlValue[]): number {
  return Number(db.prepare(sql).run(...params).lastInsertRowid);
}
/** First column of the first row, or a fallback. */
export function scalar<T extends SqlValue>(
  db: Db,
  sql: string,
  params: SqlValue[],
  fallback: T,
): T {
  const row = db.prepare(sql).get(...params) as Record<string, SqlValue> | undefined;
  if (!row) return fallback;
  const v = Object.values(row)[0];
  return (v ?? fallback) as T;
}
