import { ROLES, type Role } from '../shared/permissions.ts';
import { all, get, insert, run, tx } from './db/core.ts';
import type { Db } from './db/core.ts';
import type { Config } from './config.ts';
import type { Actor } from './domain/context.ts';
import { audit } from './domain/audit.ts';
import type { Ctx } from './domain/context.ts';
import { conflict, notFound, tooMany, unauthorized, unprocessable } from './lib/errors.ts';
import { hashSecret, randomToken, safeEqual, sha256Hex, verifySecret } from './lib/crypto.ts';

export const COOKIE_NAME = 'ush_sid';

const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;

/** A PIN is 6 to 12 digits. It is rate limited and locked out, never the only protection. */
export const isValidPin = (pin: unknown): pin is string =>
  typeof pin === 'string' && /^\d{6,12}$/.test(pin);

interface UserRow {
  id: number;
  username: string;
  name: string;
  role: Role;
  pin_hash: string;
  active: number;
}

let dummyHash: Promise<string> | undefined;

export interface Session {
  token: string;
  csrf: string;
  actor: Actor;
}

/**
 * Check a username and PIN. After 5 wrong tries the account is locked for 30 seconds, doubling each
 * time up to 15 minutes. A wrong PIN and an unknown username look the same, in message and in time.
 */
export async function login(
  db: Db,
  config: Config,
  now: () => number,
  username: string,
  pin: string,
): Promise<Session> {
  const key = username.trim().toLowerCase();
  const attempts = get<{ failures: number; locked_until: number }>(
    db,
    'SELECT failures, locked_until FROM login_attempts WHERE username = ?',
    key,
  );
  if (attempts && attempts.locked_until > now()) {
    throw tooMany(
      `Too many wrong tries. Wait ${Math.ceil((attempts.locked_until - now()) / 1000)} seconds and try again.`,
      Math.ceil((attempts.locked_until - now()) / 1000),
    );
  }
  const user = get<UserRow>(
    db,
    'SELECT id, username, name, role, pin_hash, active FROM users WHERE username = ?',
    key,
  );
  dummyHash ??= hashSecret('not-a-real-pin', config.pbkdf2Iterations);
  const ok = await verifySecret(pin, user ? user.pin_hash : await dummyHash);
  if (!user || !ok || user.active !== 1) {
    const failures = (attempts?.failures ?? 0) + 1;
    const lock =
      failures >= MAX_FAILURES
        ? Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (failures - MAX_FAILURES))
        : 0;
    run(
      db,
      `INSERT INTO login_attempts (username, failures, locked_until, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
      key,
      failures,
      lock ? now() + lock : 0,
      now(),
    );
    throw unauthorized('That username and PIN do not match.');
  }
  run(db, 'DELETE FROM login_attempts WHERE username = ?', key);
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = now();
  insert(
    db,
    'INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?)',
    await sha256Hex(token),
    user.id,
    csrf,
    t,
    t,
    t + config.sessionTtlMs,
  );
  return { token, csrf, actor: actorFor(db, user) };
}

/** Officers and auditors see every market; a collector or supervisor only the markets assigned to them. */
function actorFor(db: Db, user: Pick<UserRow, 'id' | 'name' | 'role'>): Actor {
  const marketIds =
    user.role === 'officer' || user.role === 'auditor'
      ? all<{ id: number }>(db, 'SELECT id FROM markets ORDER BY id').map((m) => m.id)
      : all<{ market_id: number }>(
          db,
          'SELECT market_id FROM user_markets WHERE user_id = ? ORDER BY market_id',
          user.id,
        ).map((m) => m.market_id);
  return { id: user.id, name: user.name, role: user.role, marketIds };
}

export type LoadedSession =
  { actor: Actor; csrf: string; expiresAt: number; idleAt: number } | 'idle' | null;

/** Look a session up. Past its idle limit it is deleted and reported as `idle` so the page can say why. */
export async function loadSession(
  db: Db,
  config: Config,
  now: () => number,
  token: string | undefined,
): Promise<LoadedSession> {
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = get<UserRow & { csrf_token: string; last_seen_at: number; expires_at: number }>(
    db,
    `SELECT s.csrf_token, s.last_seen_at, s.expires_at, u.id, u.username, u.name, u.role, u.pin_hash, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    hash,
  );
  if (!row) return null;
  const t = now();
  if (row.expires_at <= t || row.active !== 1) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return null;
  }
  if (t - row.last_seen_at > config.idleTimeoutMs) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return 'idle';
  }
  if (t - row.last_seen_at > 20_000)
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', t, hash);
  return {
    actor: actorFor(db, row),
    csrf: row.csrf_token,
    expiresAt: row.expires_at,
    idleAt: Math.max(t, row.last_seen_at) + config.idleTimeoutMs,
  };
}

export async function logout(db: Db, token: string | undefined): Promise<void> {
  if (token) run(db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
}

export const csrfOk = (sent: string | undefined, expected: string): boolean =>
  !!sent && safeEqual(sent, expected);

export interface NewUser {
  username: string;
  name: string;
  role: Role;
  pin: string;
  marketIds: number[];
}

export async function createUser(ctx: Ctx, config: Config, u: NewUser): Promise<number> {
  if (!ROLES.includes(u.role)) throw unprocessable('Unknown role.', 'role');
  if (!isValidPin(u.pin)) throw unprocessable('The PIN must be 6 to 12 digits.', 'pin');
  if (!/^[a-z0-9._-]{2,40}$/.test(u.username))
    throw unprocessable('Use 2 to 40 lowercase letters, digits, dots or dashes.', 'username');
  if (u.role === 'collector' && u.marketIds.length !== 1)
    throw unprocessable('A collector works in exactly one market.', 'marketIds');
  if (u.role === 'supervisor' && u.marketIds.length < 1)
    throw unprocessable('A supervisor needs at least one market.', 'marketIds');
  const pinHash = await hashSecret(u.pin, config.pbkdf2Iterations);
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM users WHERE username = ?', u.username))
      throw conflict('That username is taken.', 'duplicate_username');
    const id = insert(
      ctx.db,
      'INSERT INTO users (username, name, role, pin_hash, created_at) VALUES (?,?,?,?,?)',
      u.username,
      u.name,
      u.role,
      pinHash,
      ctx.now(),
    );
    if (u.role === 'collector' || u.role === 'supervisor')
      for (const m of u.marketIds)
        run(ctx.db, 'INSERT INTO user_markets (user_id, market_id) VALUES (?,?)', id, m);
    audit(ctx, 'user.create', 'user', id, { username: u.username, role: u.role });
    return id;
  });
}

export function setUserActive(ctx: Ctx, id: number, active: boolean): void {
  tx(ctx.db, () => {
    const u = get<{ id: number; role: Role }>(
      ctx.db,
      'SELECT id, role FROM users WHERE id = ?',
      id,
    );
    if (!u) throw notFound('That user does not exist.');
    if (id === ctx.actor.id && !active)
      throw conflict('You cannot switch off your own account.', 'self_deactivate');
    run(ctx.db, 'UPDATE users SET active = ? WHERE id = ?', active ? 1 : 0, id);
    if (!active) run(ctx.db, 'DELETE FROM sessions WHERE user_id = ?', id);
    audit(ctx, active ? 'user.activate' : 'user.deactivate', 'user', id);
  });
}

export async function resetPin(ctx: Ctx, config: Config, id: number, pin: string): Promise<void> {
  if (!isValidPin(pin)) throw unprocessable('The PIN must be 6 to 12 digits.', 'pin');
  const hash = await hashSecret(pin, config.pbkdf2Iterations);
  tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM users WHERE id = ?', id))
      throw notFound('That user does not exist.');
    run(ctx.db, 'UPDATE users SET pin_hash = ? WHERE id = ?', hash, id);
    run(ctx.db, 'DELETE FROM sessions WHERE user_id = ?', id);
    run(
      ctx.db,
      'DELETE FROM login_attempts WHERE username = (SELECT username FROM users WHERE id = ?)',
      id,
    );
    audit(ctx, 'user.reset_pin', 'user', id);
  });
}
