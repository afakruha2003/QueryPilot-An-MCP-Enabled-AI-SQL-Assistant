import test from 'node:test'
import assert from 'node:assert/strict'
import { createAssistantRateLimiter } from './ai-rate-limit.js'

function request(limiter, accountId) {
  const headers = {}
  let error = null
  let nextCount = 0
  limiter({ account: accountId === null ? null : { id: accountId } },
    { set(name, value) { headers[name] = value } }, (value) => { nextCount += 1; error = value || null })
  return { headers, error, nextCount }
}

test('assistant throttles per account, preserves account isolation, and resets after the fixed window', () => {
  let now = 1000
  const limit = createAssistantRateLimiter({ limit: 2, windowMs: 5000, now: () => now })
  assert.equal(request(limit, 1).error, null)
  assert.equal(request(limit, 1).error, null)
  const blocked = request(limit, 1)
  assert.equal(blocked.error.code, 'AI_RATE_LIMIT')
  assert.equal(blocked.error.status, 429)
  assert.equal(blocked.headers['Retry-After'], '5')
  assert.equal(request(limit, 2).error, null)
  now = 6000
  assert.equal(request(limit, 1).error, null)
})

test('assistant limiter fails closed without an authenticated account and bounds tracked accounts', () => {
  const limit = createAssistantRateLimiter({ limit: 1, windowMs: 1000, maxAccounts: 1, now: () => 1000 })
  assert.equal(request(limit, null).error.status, 401)
  assert.equal(request(limit, 1).error, null)
  const blocked = request(limit, 2)
  assert.equal(blocked.error.status, 429)
  assert.equal(blocked.headers['Retry-After'], '1')
})
