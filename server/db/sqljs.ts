/**
 * Adapter that lets the server run on sql.js (SQLite compiled to WebAssembly) in the browser demo
 * and in the parity run of the tests (`npm run test:sqljs`). It takes the sql.js module as an
 * argument, so this file adds no runtime dependency of its own.
 */
import type { Database, SqlJsStatic } from 'sql.js';
import type { Db, RunResult, SqlValue, Statement } from './core.ts';
import { migrate } from './schema.ts';

export interface SqlJsDb extends Db {
  /** Serialise the database file. SQLite drops per-connection settings when sql.js exports, so they are re-applied. */
  export(): Uint8Array;
  close(): void;
}

const TX_START = /^\s*(BEGIN|SAVEPOINT)\b/i;
const TX_END = /^\s*(COMMIT|END|ROLLBACK)\b(?!\s+TO\b)/i;

export function openSqlJsDb(SQL: SqlJsStatic, data?: Uint8Array): SqlJsDb {
  const raw: Database = data ? new SQL.Database(data) : new SQL.Database();
  let inTx = false;
  const settings = () => raw.exec('PRAGMA foreign_keys = ON');
  settings();

  const track = (sql: string) => {
    if (TX_START.test(sql)) inTx = true;
    else if (TX_END.test(sql)) inTx = false;
  };

  const statement = (sql: string): Statement => {
    const withStmt = <T>(params: SqlValue[], fn: (s: ReturnType<Database['prepare']>) => T): T => {
      const stmt = raw.prepare(sql);
      try {
        if (params.length) stmt.bind(params);
        return fn(stmt);
      } finally {
        stmt.free();
      }
    };
    return {
      all: (...params) =>
        withStmt(params, (s) => {
          const rows: unknown[] = [];
          while (s.step()) rows.push(s.getAsObject());
          return rows;
        }),
      get: (...params) => withStmt(params, (s) => (s.step() ? s.getAsObject() : undefined)),
      run: (...params): RunResult => {
        withStmt(params, (s) => {
          s.step();
        });
        const changes = raw.getRowsModified();
        const id = raw.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0];
        return { changes, lastInsertRowid: Number(id ?? 0) };
      },
    };
  };

  const db: SqlJsDb = {
    get isTransaction() {
      return inTx;
    },
    exec(sql) {
      try {
        raw.run(sql);
      } catch (err) {
        // A failed statement inside a transaction leaves SQLite's own state; ROLLBACK resets it.
        if (TX_END.test(sql)) inTx = false;
        throw err;
      }
      track(sql);
    },
    prepare: statement,
    export() {
      if (inTx) throw new Error('Cannot export while a transaction is open');
      const bytes = raw.export();
      settings();
      return bytes;
    },
    close() {
      raw.close();
    },
  };
  migrate(db);
  return db;
}
