export const accountFields = 'id, username, full_name AS "fullName", role, last_sign_in AS "lastSignIn"'

export async function recordAccountAction(client, actor, action, targetId, oldValues = null, newValues = null) {
  await client.query(
    `INSERT INTO app.audit_events
       (actor_id, actor_username, action, target_type, target_id, old_values, new_values)
     VALUES ($1, $2, $3, 'account', $4, $5, $6)`,
    [actor.id, actor.username, action, targetId, oldValues, newValues],
  )
}
