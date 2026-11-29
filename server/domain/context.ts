import type { Clock } from '../../shared/time.ts';
import type { Role } from '../../shared/permissions.ts';
import type { Db } from '../db/core.ts';
import type { Keys } from './keys.ts';

export interface Actor {
  id: number | null;
  name: string;
  /** A signed-in role, or `public` for a visitor using the pay and verify pages. */
  role: Role | 'public';
  /** The markets this person may work in. Officers and auditors are assigned every market. */
  marketIds: number[];
}

/** Everything a domain function needs. Time and the actor are explicit; nothing reads a global clock. */
export interface Ctx {
  db: Db;
  /** Business time, in UTC milliseconds. */
  now: Clock;
  actor: Actor;
  requestId: string;
  keys: Keys;
}

export const SYSTEM_ACTOR: Actor = { id: null, name: 'System', role: 'officer', marketIds: [] };
export const PUBLIC_ACTOR: Actor = {
  id: null,
  name: 'Public visitor',
  role: 'public',
  marketIds: [],
};
