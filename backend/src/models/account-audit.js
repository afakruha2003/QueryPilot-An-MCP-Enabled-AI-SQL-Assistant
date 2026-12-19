import { pool } from '../config/database.js'

export async function readAccountAudit(before) {
  const { rows } = await pool.query(
    `SELECT id, actor_id AS "actorId", actor_username AS "actorUsername", action,
            target_type AS "targetType", target_id AS "targetId", occurred_at AS "occurredAt",
            old_values AS "oldValues", new_values AS "newValues"
     FROM app.audit_events WHERE ($1::bigint IS NULL OR id < $1)
     ORDER BY id DESC LIMIT 51`,
    [before ?? null],
  )
  return rows
}
