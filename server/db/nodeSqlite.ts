import { DatabaseSync } from 'node:sqlite';
import type { Db } from './core.ts';
import { migrate } from './schema.ts';

/** A SQLite database through Node's built-in driver. Used by the tests and any Node deployment. */
export function openNodeDb(file = ':memory:'): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  const handle = db as unknown as Db;
  migrate(handle);
  return handle;
}
