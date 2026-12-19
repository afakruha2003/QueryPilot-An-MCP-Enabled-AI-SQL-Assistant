import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { pool } from './config/database.js'

const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173'
const base = 'http://127.0.0.1:' + (process.env.PORT || 3001) + '/api'
const username = 'smoke-' + randomBytes(5).toString('hex')
const password = randomBytes(18).toString('hex')
const changedPassword = randomBytes(18).toString('hex')
const resetPassword = randomBytes(18).toString('hex')

async function request(path, expected, { method = 'GET', body, cookie, requestOrigin = origin } = {}) {
  const headers = { Origin: requestOrigin }
  if (body) headers['Content-Type'] = 'application/json'
  if (cookie) headers.Cookie = cookie
  const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) })
  const data = response.status === 204 ? undefined : await response.json()
  assert.equal(response.status, expected, method + ' ' + path + ' returned ' + (data?.error?.code || response.status))
  const session = response.headers.get('set-cookie')?.split(';')[0]
  return { data, session }
}

const login = (username, password, status = 200) =>
  request('/auth/login', status, { method: 'POST', body: { username, password } })

let admin
let employee
try {
  await request('/health', 200)
  await request('/employees', 401)
  admin = (await login(process.env.BOOTSTRAP_ADMIN_USERNAME, process.env.BOOTSTRAP_ADMIN_PASSWORD)).session
  await request('/employees', 403, {
    method: 'POST', cookie: admin, requestOrigin: 'https://example.invalid',
    body: { username, fullName: 'Smoke Test', password },
  })
  const adminCredentials = { cookie: admin }
  const created = await request('/employees', 201, {
    method: 'POST', ...adminCredentials, body: { username, fullName: 'Smoke Test', password },
  })
  employee = created.data.employee
  const { session } = await login(username, password)
  await request('/auth/me', 200, { cookie: session })
  await request('/employees', 403, { cookie: session })
  await request('/audit', 403, { cookie: session })
  await request('/auth/password', 204, {
    method: 'POST', cookie: session, body: { currentPassword: password, newPassword: changedPassword },
  })
  await request('/auth/me', 401, { cookie: session })
  const changed = (await login(username, changedPassword)).session
  const tokenHash = createHash('sha256').update(changed.split('=')[1]).digest('hex')
  await pool.query("UPDATE app.sessions SET last_activity = now() - interval '31 minutes' WHERE token_hash = $1", [tokenHash])
  await request('/auth/me', 401, { cookie: changed })
  const active = (await login(username, changedPassword)).session
  await request('/employees/' + employee.id + '/password', 204, {
    ...adminCredentials, method: 'POST', body: { password: resetPassword },
  })
  await request('/auth/me', 401, { cookie: active })
  await login(username, changedPassword, 401)
  const reset = (await login(username, resetPassword)).session
  await request('/employees/' + employee.id, 204, { ...adminCredentials, method: 'DELETE' })
  await request('/auth/me', 401, { cookie: reset })
  const { data: audit } = await request('/audit', 200, adminCredentials)
  for (const action of ['account.created', 'account.password_changed', 'account.password_reset', 'account.deleted']) {
    assert(audit.events.some((event) => event.targetId === employee.id && event.action === action), action)
  }
  const auditJson = JSON.stringify(audit.events)
  for (const secret of [password, changedPassword, resetPassword]) assert(!auditJson.includes(secret))
  employee = null
  console.log('Passed login, permissions, session expiry and revocation, account management, CSRF and audit checks.')
} finally {
  try {
    if (admin && employee) {
      await request('/employees/' + employee.id, 204, { cookie: admin, method: 'DELETE' }).catch(() => {})
    }
    if (admin) await request('/auth/logout', 204, { cookie: admin, method: 'POST' })
  } finally {
    await pool.end()
  }
}
