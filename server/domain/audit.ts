import { insert } from '../db/core.ts';
import type { Ctx } from './context.ts';

/** One audit row for a state change. Detail holds ids and amounts, never phone numbers or secrets. */
export function audit(
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: number | string,
  detail: Record<string, unknown> = {},
): void {
  insert(
    ctx.db,
    `INSERT INTO audit_log (at, actor_id, actor_name, actor_role, action, entity, entity_id, detail, request_id)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ctx.now(),
    ctx.actor.id,
    ctx.actor.name,
    ctx.actor.role,
    action,
    entity,
    String(entityId),
    JSON.stringify(detail),
    ctx.requestId,
  );
}
