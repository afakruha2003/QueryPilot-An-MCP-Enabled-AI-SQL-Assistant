import { ApiError } from './api-error.js'

const MAX_TRACKED_ACCOUNTS = 10_000

function setting(name, fallback, min, max) {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name])
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`)
  }
  return value
}

export function createAssistantRateLimiter({ limit = 10, windowMs = 60_000, now = Date.now,
  maxAccounts = MAX_TRACKED_ACCOUNTS } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 ||
      !Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 3_600_000 ||
      !Number.isInteger(maxAccounts) || maxAccounts < 1) throw new Error('Invalid assistant rate-limit settings.')
  const attempts = new Map()
  return function limitAssistant(req, res, next) {
    const accountId = req.account?.id
    if (accountId === undefined || accountId === null) return next(new ApiError(401, 'SESSION_REQUIRED', 'Please sign in.'))
    const current = now()
    for (const [id, entry] of attempts) if (entry.expiresAt <= current) attempts.delete(id)
    const key = String(accountId)
    let entry = attempts.get(key)
    if (!entry) {
      if (attempts.size >= maxAccounts) {
        res.set('Retry-After', String(Math.ceil(windowMs / 1000)))
        return next(new ApiError(429, 'AI_RATE_LIMIT', 'The assistant is busy. Try again shortly.'))
      }
      entry = { count: 0, expiresAt: current + windowMs }
      attempts.set(key, entry)
    }
    if (entry.count >= limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.expiresAt - current) / 1000))))
      return next(new ApiError(429, 'AI_RATE_LIMIT', 'You have sent too many assistant requests. Try again shortly.'))
    }
    entry.count += 1
    next()
  }
}

export const limitAssistant = createAssistantRateLimiter({
  limit: setting('AI_RATE_LIMIT', 10, 1, 1000),
  windowMs: setting('AI_RATE_WINDOW_MS', 60_000, 1000, 3_600_000),
})
