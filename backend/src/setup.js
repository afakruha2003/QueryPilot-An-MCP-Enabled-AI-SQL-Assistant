import { readFile } from 'node:fs/promises'
import { pool, transaction } from './config/database.js'
import { hashPassword, isRecoveryEmail, readUsername } from './services/passwords.js'

try {
  const username = readUsername(process.env.BOOTSTRAP_ADMIN_USERNAME)
  const passwordHash = await hashPassword(process.env.BOOTSTRAP_ADMIN_PASSWORD)
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || null
  if (email && !isRecoveryEmail(email)) throw new Error('Invalid recovery address')
  const schema = await readFile(new URL('./models/accounts.sql', import.meta.url), 'utf8')
  await transaction(async (client) => {
    await client.query(schema)
    const { rows: [account] } = await client.query(
      'SELECT role FROM app.accounts WHERE username = $1', [username],
    )
    if (account && account.role !== 'admin') throw new Error('Username already in use')
    await client.query(
      `INSERT INTO app.accounts (username, full_name, role, password_hash, recovery_email)
       VALUES ($1, 'Business Admin', 'admin', $2, $3)
       ON CONFLICT (username) DO NOTHING`,
      [username, passwordHash, email],
    )
    if (email) {
      const { rows } = await client.query(
        `UPDATE app.accounts SET recovery_email = $2
         WHERE username = $1 AND role = 'admin' AND recovery_email IS DISTINCT FROM $2 RETURNING id`,
        [username, email],
      )
      if (rows.length) await client.query('DELETE FROM app.password_recovery WHERE account_id = $1', [rows[0].id])
    }
  })
  console.log('Application tables are ready and the bootstrap administrator exists.')
} catch {
  console.error('Setup failed. Check the database connection and bootstrap admin settings.')
  process.exitCode = 1
} finally {
  await pool.end()
}
