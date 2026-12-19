export async function readFormRecord(pool, form, id) {
  const { rows: [record] } = await pool.query(
    'SELECT ' + form.select + ' FROM ' + form.table + ' WHERE ' + form.key + '::text = $1', [id],
  )
  return record
}

export async function readRetailAudit(pool, datasetId, before) {
  const { rows } = await pool.query(
    `SELECT id, actor_username AS "actorUsername", action, target_type AS "targetType", target_id AS "targetId",
            occurred_at AS "occurredAt", old_values AS "oldValues", new_values AS "newValues"
     FROM retail_audit.form_events WHERE dataset_id = $1 AND ($2::bigint IS NULL OR id < $2)
     ORDER BY id DESC LIMIT 51`, [datasetId, before],
  )
  return rows
}
