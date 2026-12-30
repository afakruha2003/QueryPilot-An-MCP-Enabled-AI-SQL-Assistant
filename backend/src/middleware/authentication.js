import { pool } from '../config/database.js'
import { cookieName, cookieOptions } from '../config/http.js'
import { accountFields } from '../models/accounts.js'
import { sessionHash } from '../services/session-tokens.js'
import { ApiError } from './api-error.js'
import { route } from './http.js'

const loginAttempts = new Map()

export const requireSession = route(async (req, res, next) => {
  req.sessionHash = sessionHash(req)
  const { rows: [account] } = await pool.query(
    `WITH active_session AS (
       UPDATE app.sessions SET last_activity = now()
       WHERE token_hash = $1
         AND last_activity > now() - interval '30 minutes'
         AND created_at > now() - interval '8 hours'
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

export function requireAdmin(req, res, next) {
  if (req.account.role !== 'admin') {
    return next(new ApiError(403, 'ADMIN_REQUIRED', 'Business Admin access is required.'))
  }
  next()
}
export function limitAuthentication(req, res, next) {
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
