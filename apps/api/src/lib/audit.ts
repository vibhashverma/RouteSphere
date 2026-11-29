import type { Db } from '../db/pool.js';

export async function audit(db: Db, actorId: string | null, action: string, entity: string, entityId: string | null, detail?: object, requestId?: string) {
  await db.query(
    `INSERT INTO audit_logs(actor_id,action,entity,entity_id,detail,request_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [actorId, action, entity, entityId, detail ? JSON.stringify(detail) : null, requestId ?? null]);
}
