import { pool, transaction } from '../config/database.js'
import { ApiError } from '../middleware/api-error.js'
import { accountFields, recordAccountAction } from '../models/accounts.js'
import { hashPassword, readUsername } from './passwords.js'

export async function listEmployees() {
  const { rows } = await pool.query(
    `SELECT ${accountFields} FROM app.accounts WHERE role = 'employee' ORDER BY username`,
  )
  return rows
}

export async function createEmployee(actor, { username: input, fullName, password }) {
  const username = readUsername(input)
  const name = typeof fullName === 'string' ? fullName.trim() : ''
  if (!name || name.length > 120 || name.includes('\0')) {
    throw new ApiError(400, 'INVALID_NAME', 'Enter a name of up to 120 characters.')
  }
  const passwordHash = await hashPassword(password)
  const employee = await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      `INSERT INTO app.accounts (username, full_name, role, password_hash)
       VALUES ($1, $2, 'employee', $3)
       ON CONFLICT (username) DO NOTHING RETURNING ${accountFields}`,
      [username, name, passwordHash],
    )
    if (!account) throw new ApiError(409, 'USERNAME_TAKEN', 'This username is already in use.')
    await recordAccountAction(client, actor, 'account.created', account.id, null, account)
    return account
  })
  return employee
}

export async function resetEmployeePassword(actor, id, password) {
  const passwordHash = await hashPassword(password)
  await transaction(async (client) => {
    const { rowCount } = await client.query(
      "UPDATE app.accounts SET password_hash = $1 WHERE id = $2 AND role = 'employee'",
      [passwordHash, id],
    )
    if (!rowCount) throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee account was not found.')
    await client.query('DELETE FROM app.sessions WHERE account_id = $1', [id])
    await recordAccountAction(client, actor, 'account.password_reset', id)
  })
}

export async function deleteEmployee(actor, id) {
  await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      `DELETE FROM app.accounts WHERE id = $1 AND role = 'employee' RETURNING ${accountFields}`,
      [id],
    )
    if (!account) throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee account was not found.')
    await recordAccountAction(client, actor, 'account.deleted', account.id, account)
  })
}
