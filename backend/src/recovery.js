import { createHash, randomBytes } from 'node:crypto'
import nodemailer from 'nodemailer'
import { pool, transaction } from './db.js'
import { ApiError, hashPassword, isRecoveryEmail } from './passwords.js'

const genericMessage = 'If the address is registered for administrator recovery, a reset link will be sent.'
const tokenHash = (token) => createHash('sha256').update(token).digest('hex')

function createTransport() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, SMTP_LOCAL_INSECURE } = process.env
  if (![SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM].some(Boolean)) return null
  const localInsecure = SMTP_LOCAL_INSECURE === 'true'
  if (!SMTP_HOST || !SMTP_FROM || Boolean(SMTP_USER) !== Boolean(SMTP_PASSWORD) ||
      (localInsecure && (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1'].includes(SMTP_HOST)))) {
    throw new Error('Check SMTP host, sender, credentials and TLS settings.')
  }
  const port = Number(SMTP_PORT || 587)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMTP port.')
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: !localInsecure && port !== 465,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
}

const transport = createTransport()

async function sendLink(email, origin) {
  if (!transport || !isRecoveryEmail(email)) return
  const token = randomBytes(32).toString('hex')
  const hash = tokenHash(token)
  const { rowCount } = await pool.query(
    `INSERT INTO app.password_recovery (account_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '30 minutes'
     FROM app.accounts WHERE role = 'admin' AND lower(recovery_email) = $1 FOR UPDATE
     ON CONFLICT (account_id) DO UPDATE
     SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`,
    [email, hash],
  )
  if (!rowCount) return
  const link = new URL('/', origin)
  link.hash = 'reset-password=' + token
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: 'Reset your QueryPilot administrator password',
      text: 'Use this link within 30 minutes to reset your QueryPilot password:\n\n' + link +
        '\n\nIf you did not request a password reset, you can ignore this message.',
    })
  } catch (error) {
    await pool.query('DELETE FROM app.password_recovery WHERE token_hash = $1', [hash])
    throw error
  }
}

export function registerRecovery(app, { route, origin, limitAuthentication, cookieName, cookieOptions }) {
  let pendingDeliveries = 0
  app.post('/api/auth/recovery', limitAuthentication, (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
    res.status(202).json({ message: genericMessage })
    if (!transport || pendingDeliveries >= 20) return
    pendingDeliveries += 1
    void sendLink(email, origin)
      .catch(() => console.error('Administrator recovery delivery failed', req.referenceId))
      .finally(() => { pendingDeliveries -= 1 })
  })

  app.post('/api/auth/recovery/reset', limitAuthentication, route(async (req, res) => {
    const { token, password } = req.body || {}
    const invalidToken = new ApiError(400, 'INVALID_RECOVERY_TOKEN', 'This reset link is invalid or expired.')
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw invalidToken
    const hash = tokenHash(token)
    const { rows: [candidate] } = await pool.query(
      'SELECT account_id FROM app.password_recovery WHERE token_hash = $1 AND expires_at > now()',
      [hash],
    )
    if (!candidate) throw invalidToken
    const passwordHash = await hashPassword(password)
    await transaction(async (client) => {
      const { rows: [account] } = await client.query(
        "SELECT id, username FROM app.accounts WHERE id = $1 AND role = 'admin' FOR UPDATE", [candidate.account_id],
      )
      if (!account) throw invalidToken
      const { rowCount } = await client.query(
        'DELETE FROM app.password_recovery WHERE account_id = $1 AND token_hash = $2 AND expires_at > now()',
        [account.id, hash],
      )
      if (!rowCount) throw invalidToken
      await client.query('UPDATE app.accounts SET password_hash = $1 WHERE id = $2', [passwordHash, account.id])
      await client.query('DELETE FROM app.sessions WHERE account_id = $1', [account.id])
      await client.query(
        `INSERT INTO app.audit_events (actor_id, actor_username, action, target_type, target_id)
         VALUES ($1, $2, 'account.password_recovered', 'account', $1::bigint::text)`,
        [account.id, account.username],
      )
    })
    res.clearCookie(cookieName, cookieOptions).status(204).end()
  }))
}
