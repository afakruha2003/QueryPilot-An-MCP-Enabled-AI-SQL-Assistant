import { createHash, randomBytes, randomUUID } from 'node:crypto'
import express from 'express'
import { pool, transaction } from './db.js'
import { registerRetailSnapshots } from './retail-snapshots.js'
import { registerRecovery } from './recovery.js'
import { ApiError, comparePassword, hashPassword, passwordCanBeChecked, readUsername } from './passwords.js'

const app = express()
const production = process.env.NODE_ENV === 'production'
const origin = new URL(process.env.FRONTEND_ORIGIN || 'http://localhost:5173').origin
if (!process.env.DATABASE_URL || (production && !origin.startsWith('https://'))) {
  throw new Error('Configure DATABASE_URL and an HTTPS frontend origin for production.')
}
const cookieName = production ? '__Host-querypilot_session' : 'querypilot_session'
const cookieOptions = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' }
const dummyHash = await hashPassword(randomBytes(24).toString('hex'))
const accountFields = 'id, username, full_name AS "fullName", role, last_sign_in AS "lastSignIn"'
const loginAttempts = new Map()
const hashToken = (token) => createHash('sha256').update(token).digest('hex')
const route = (work) => (req, res, next) => Promise.resolve(work(req, res, next)).catch(next)

app.disable('x-powered-by')
app.use('/api', (req, res, next) => {
  req.referenceId = randomUUID()
  res.set({
    'X-Request-Id': req.referenceId,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  })
  if (req.get('origin') && req.get('origin') !== origin) {
    return next(new ApiError(403, 'INVALID_ORIGIN', 'Request origin is not allowed.'))
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin) {
    return next(new ApiError(403, 'INVALID_ORIGIN', 'Request origin is not allowed.'))
  }
  next()
})
app.use(express.json({ limit: '16kb' }))

function sessionHash(req) {
  const cookie = req.headers.cookie?.split(';').map((entry) => entry.trim())
    .find((entry) => entry.startsWith(cookieName + '='))
  const token = cookie?.slice(cookieName.length + 1)
  return /^[a-f0-9]{64}$/.test(token || '') ? hashToken(token) : null
}

const requireSession = route(async (req, res, next) => {
  req.sessionHash = sessionHash(req)
  const { rows: [account] } = await pool.query(
    `WITH active_session AS (
       UPDATE app.sessions SET last_activity = now()
       WHERE token_hash = $1 AND last_activity > now() - interval '30 minutes'
       RETURNING account_id
     )
     SELECT ${accountFields} FROM app.accounts
     JOIN active_session ON active_session.account_id = accounts.id`,
    [req.sessionHash],
  )
  if (!account) {
    res.clearCookie(cookieName, cookieOptions)
    throw new ApiError(401, 'SESSION_REQUIRED', 'Please sign in. Your session may have expired.')
  }
  req.account = account
  next()
})

function requireAdmin(req, res, next) {
  if (req.account.role !== 'admin') {
    return next(new ApiError(403, 'ADMIN_REQUIRED', 'Business Admin access is required.'))
  }
  next()
}

async function recordAccountAction(client, actor, action, targetId, oldValues = null, newValues = null) {
  await client.query(
    `INSERT INTO app.audit_events
       (actor_id, actor_username, action, target_type, target_id, old_values, new_values)
     VALUES ($1, $2, $3, 'account', $4, $5, $6)`,
    [actor.id, actor.username, action, targetId, oldValues, newValues],
  )
}

app.get('/api/health', route(async (_req, res) => {
  await pool.query('SELECT 1 FROM app.accounts LIMIT 1')
  res.json({ status: 'ok' })
}))

function limitAuthentication(req, res, next) {
  const now = Date.now()
  for (const [ip, window] of loginAttempts) {
    if (window.expiresAt <= now) loginAttempts.delete(ip)
  }
  const attempts = loginAttempts.get(req.ip) || { count: 0, expiresAt: now + 60_000 }
  if (attempts.count >= 10 || (!loginAttempts.has(req.ip) && loginAttempts.size >= 1000)) {
    res.set('Retry-After', '60')
    return next(new ApiError(429, 'AUTH_LIMIT', 'Too many authentication attempts. Try again in a minute.'))
  }
  attempts.count += 1
  loginAttempts.set(req.ip, attempts)
  next()
}

registerRecovery(app, { route, origin, limitAuthentication, cookieName, cookieOptions })

app.post('/api/auth/login', limitAuthentication, route(async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : ''
  const password = req.body?.password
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
    await client.query("DELETE FROM app.sessions WHERE last_activity <= now() - interval '30 minutes'")
    await client.query('DELETE FROM app.sessions WHERE token_hash = $1', [sessionHash(req)])
    await client.query('INSERT INTO app.sessions (token_hash, account_id) VALUES ($1, $2)', [hashToken(token), account.id])
    return account
  })
  res.cookie(cookieName, token, cookieOptions).json({ user })
}))

app.get('/api/auth/me', requireSession, (req, res) => res.json({ user: req.account }))
app.post('/api/auth/logout', route(async (req, res) => {
  await pool.query('DELETE FROM app.sessions WHERE token_hash = $1', [sessionHash(req)])
  res.clearCookie(cookieName, cookieOptions).status(204).end()
}))

app.post('/api/auth/password', requireSession, route(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  const passwordHash = await hashPassword(newPassword)
  await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      'SELECT password_hash FROM app.accounts WHERE id = $1 FOR UPDATE', [req.account.id],
    )
    if (!account || !passwordCanBeChecked(currentPassword) ||
        !await comparePassword(currentPassword, account.password_hash)) {
      throw new ApiError(400, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect.')
    }
    await client.query('UPDATE app.accounts SET password_hash = $1 WHERE id = $2', [passwordHash, req.account.id])
    await client.query('DELETE FROM app.sessions WHERE account_id = $1', [req.account.id])
    await client.query('DELETE FROM app.password_recovery WHERE account_id = $1', [req.account.id])
    await recordAccountAction(client, req.account, 'account.password_changed', req.account.id)
  })
  res.clearCookie(cookieName, cookieOptions).status(204).end()
}))

const employees = express.Router()
employees.use(requireSession, requireAdmin)
employees.get('/', route(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT ${accountFields} FROM app.accounts WHERE role = 'employee' ORDER BY username`,
  )
  res.json({ employees: rows })
}))

employees.post('/', route(async (req, res) => {
  const { username: input, fullName, password } = req.body || {}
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
    await recordAccountAction(client, req.account, 'account.created', account.id, null, account)
    return account
  })
  res.status(201).json({ employee })
}))

employees.param('id', (req, _res, next, id) => {
  if (!/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
    return next(new ApiError(400, 'INVALID_ACCOUNT_ID', 'Invalid employee identifier.'))
  }
  next()
})
employees.post('/:id/password', route(async (req, res) => {
  const passwordHash = await hashPassword(req.body?.password)
  await transaction(async (client) => {
    const { rowCount } = await client.query(
      "UPDATE app.accounts SET password_hash = $1 WHERE id = $2 AND role = 'employee'",
      [passwordHash, req.params.id],
    )
    if (!rowCount) throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee account was not found.')
    await client.query('DELETE FROM app.sessions WHERE account_id = $1', [req.params.id])
    await recordAccountAction(client, req.account, 'account.password_reset', req.params.id)
  })
  res.status(204).end()
}))
employees.delete('/:id', route(async (req, res) => {
  await transaction(async (client) => {
    const { rows: [account] } = await client.query(
      `DELETE FROM app.accounts WHERE id = $1 AND role = 'employee' RETURNING ${accountFields}`,
      [req.params.id],
    )
    if (!account) throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee account was not found.')
    await recordAccountAction(client, req.account, 'account.deleted', account.id, account)
  })
  res.status(204).end()
}))
app.use('/api/employees', employees)

app.get('/api/audit', requireSession, requireAdmin, route(async (req, res) => {
  const before = req.query.before
  if (before !== undefined && (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before) ||
      BigInt(before) > 9223372036854775807n)) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Invalid audit cursor.')
  }
  const { rows } = await pool.query(
    `SELECT id, actor_id AS "actorId", actor_username AS "actorUsername", action,
            target_type AS "targetType", target_id AS "targetId", occurred_at AS "occurredAt",
            old_values AS "oldValues", new_values AS "newValues"
     FROM app.audit_events WHERE ($1::bigint IS NULL OR id < $1)
     ORDER BY id DESC LIMIT 51`,
    [before ?? null],
  )
  res.json({ events: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null })
}))

await registerRetailSnapshots(app, { route, requireSession, requireAdmin })

app.use('/api', (_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Endpoint not found.')))
app.use((error, req, res, _next) => {
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    error = new ApiError(error.status, 'INVALID_BODY', 'Send a valid JSON body within the size limit.')
  }
  if (!(error instanceof ApiError)) {
    console.error('API request failed', req.referenceId, error.code || error.name)
    error = new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong. Contact support with the reference ID.')
  }
  res.status(error.status).json({
    error: { code: error.code, message: error.message, referenceId: req.referenceId },
  })
})

const port = Number(process.env.PORT || 3001)
app.listen(port, process.env.API_HOST || '127.0.0.1', () => console.log('QueryPilot API listening on port', port))
