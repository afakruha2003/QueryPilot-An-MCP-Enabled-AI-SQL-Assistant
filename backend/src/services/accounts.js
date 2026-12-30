import { randomBytes } from 'node:crypto'
import { pool, transaction } from '../config/database.js'
import { ApiError } from '../middleware/api-error.js'
import { accountFields, recordAccountAction } from '../models/accounts.js'
import { comparePassword, hashPassword, passwordCanBeChecked } from './passwords.js'
import { hashToken } from './session-tokens.js'

const dummyHash = await hashPassword(randomBytes(24).toString('hex'))

export async function signIn(username, password, previousSessionHash) {
  const { rows: [candidate] } = await pool.query(
    'SELECT id, password_hash FROM app.accounts WHERE username = $1', [/^[a-z0-9_.-]{3,64}$/.test(username) ? username : null],
  )
  const valid = await comparePassword(passwordCanBeChecked(password) ? password : '', candidate?.password_hash || dummyHash)
  const invalidCredentials = new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.')
  if (!candidate || !valid) throw invalidCredentials

  const token = randomBytes(32).toString('hex')
  const user = await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      `UPDATE app.accounts SET last_sign_in = now()
       WHERE id = $1 AND password_hash = $2 RETURNING ${accountFields}`,
      [candidate.id, candidate.password_hash],
    )
    if (!account) throw invalidCredentials
    await client.query(`DELETE FROM app.sessions
      WHERE last_activity <= now() - interval '30 minutes'
         OR created_at <= now() - interval '8 hours'`)
    await client.query('DELETE FROM app.sessions WHERE token_hash = $1', [previousSessionHash])
    await client.query('INSERT INTO app.sessions (token_hash, account_id) VALUES ($1, $2)', [hashToken(token), account.id])
    return account
  })
  return { user, token }
}

export async function signOut(tokenHash) {
  await pool.query('DELETE FROM app.sessions WHERE token_hash = $1', [tokenHash])
}

export async function changePassword(actor, currentPassword, newPassword) {
  const passwordHash = await hashPassword(newPassword)
  await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      'SELECT password_hash FROM app.accounts WHERE id = $1 FOR UPDATE', [actor.id],
    )
    if (!account || !passwordCanBeChecked(currentPassword) ||
        !await comparePassword(currentPassword, account.password_hash)) {
      throw new ApiError(400, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect.')
    }
    await client.query('UPDATE app.accounts SET password_hash = $1 WHERE id = $2', [passwordHash, actor.id])
    await client.query('DELETE FROM app.sessions WHERE account_id = $1', [actor.id])
    await client.query('DELETE FROM app.password_recovery WHERE account_id = $1', [actor.id])
    await recordAccountAction(client, actor, 'account.password_changed', actor.id)
  })
}
