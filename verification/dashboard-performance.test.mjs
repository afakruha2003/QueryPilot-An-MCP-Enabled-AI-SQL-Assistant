import { spawn } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import net from 'node:net'
import dotenv from 'dotenv'
import pg from 'pg'
import { randomBytes } from 'node:crypto'

const root = resolve(import.meta.dirname, '..')
dotenv.config({ path: join(root, '.env') })
const env = { ...process.env }
const required = ['DATABASE_URL', 'RETAIL_READ_DATABASE_URL', 'RETAIL_WRITE_DATABASE_URL',
  'BOOTSTRAP_ADMIN_USERNAME', 'BOOTSTRAP_ADMIN_PASSWORD']
for (const key of required) if (!env[key]) throw new Error(`Missing required local setting: ${key}`)
const appDatabaseAdminUrl = env.DATABASE_URL
let temp
let appDbName
let appUrl
let child
let listener
try {
  temp = await mkdtemp(join(tmpdir(), 'querypilot-dashboard-perf-'))
  appDbName = `qp_perf_app_${randomBytes(4).toString('hex')}`
  const appAdmin = new pg.Client({ connectionString: appDatabaseAdminUrl })
  appUrl = new URL(appDatabaseAdminUrl)
  appUrl.pathname = `/${appDbName}`
  try {
    await appAdmin.connect()
    await appAdmin.query(`CREATE DATABASE "${appDbName}"`)
  } finally { await appAdmin.end().catch(() => {}) }
  const setup = spawnSync(process.execPath, ['backend/src/setup.js'], {
    cwd: root, env: { ...env, DATABASE_URL: appUrl.toString() }, encoding: 'utf8', timeout: 30_000,
  })
  if (setup.status !== 0) throw new Error('Disposable application database setup failed')
  listener = net.createServer()
  await new Promise((resolveListen, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolveListen))
  const port = listener.address().port
  await new Promise((resolveClose) => listener.close(resolveClose))
  listener = null
  const base = `http://127.0.0.1:${port}`
  const logs = []
  env.PORT = String(port)
  env.API_HOST = '127.0.0.1'
  env.DATABASE_URL = appUrl.toString()
  env.FRONTEND_ORIGIN = 'http://127.0.0.1:5173'
  env.RETAIL_BROWSE_CONFIG = resolve(root, 'database/runtime/online-retail-v1.2.1-rule-candidate-browse.json')
  env.RETAIL_ANALYTICS_CONFIG = resolve(root, 'database/runtime/online-retail-v1.2.1-rule-candidate-analytics.json')
  env.RETAIL_FORMS_CONFIG = resolve(root, 'database/forms/online-retail-v1.2.1-development.json')
  env.RETAIL_ACTIVATION_FILE = join(temp, 'activation.json')
  child = spawn(process.execPath, ['src/server.js'], { cwd: join(root, 'backend'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()))
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()))
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const readyUntil = Date.now() + 30_000
  let ready = false
  while (Date.now() < readyUntil) {
    try { if ((await fetch(base + '/api/health')).ok) { ready = true; break } } catch {}
    if (child.exitCode !== null) throw new Error('Disposable backend exited before readiness')
    await wait(200)
  }
  if (!ready) throw new Error('Disposable backend readiness timed out')
let cookie
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: env.FRONTEND_ORIGIN },
    body: JSON.stringify({ username: env.BOOTSTRAP_ADMIN_USERNAME, password: env.BOOTSTRAP_ADMIN_PASSWORD }),
  })
  if (!login.ok) throw new Error(`Admin login returned HTTP ${login.status}`)
  cookie = login.headers.get('set-cookie')?.split(';')[0]
  if (!cookie) throw new Error('Admin session cookie was not issued')
  const sessions = [{ role: 'admin', cookie }]
  for (let index = 0; index < 4; index += 1) {
    const username = `perf_${randomBytes(5).toString('hex')}`
    const password = randomBytes(18).toString('hex')
    const created = await fetch(base + '/api/employees', { method: 'POST',
      headers: { cookie, origin: env.FRONTEND_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username, fullName: `Disposable Employee ${index + 1}`, password }),
    })
    if (created.status !== 201) throw new Error(`Could not create isolated employee ${index + 1}`)
    const employeeLogin = await fetch(base + '/api/auth/login', { method: 'POST',
      headers: { origin: env.FRONTEND_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    if (!employeeLogin.ok) throw new Error(`Could not log in isolated employee ${index + 1}`)
    sessions.push({ role: 'employee', cookie: employeeLogin.headers.get('set-cookie')?.split(';')[0] })
  }
  const db = new pg.Client({ connectionString: env.RETAIL_READ_DATABASE_URL, statement_timeout: 5000 })
  await db.connect()
  const before = (await db.query('SELECT temp_bytes, temp_files, blks_read, blks_hit FROM pg_stat_database WHERE datname = current_database()')).rows[0]
  await db.end()
  const run = async (label, filterForSession = () => ({ query: '', expectedFilters: {} })) => {
    const results = await Promise.all(sessions.map(async ({ role, cookie: sessionCookie }, sessionIndex) => {
      const durations = []
      let ok = 0
      let failed = 0
      for (let i = 0; i < 20; i += 1) {
        const start = performance.now()
        let response
        try {
          const requestFilter = filterForSession(sessionIndex)
          response = await fetch(base + '/api/retail/dashboard' + requestFilter.query, { headers: { cookie: sessionCookie } })
          if (response.ok) {
            const body = await response.json()
            if (JSON.stringify(body.filters) !== JSON.stringify(requestFilter.expectedFilters)) failed += 1
            else ok += 1
          }
        } catch {
          durations.push(performance.now() - start)
          failed += 1
          continue
        }
        durations.push(performance.now() - start)
        if (!response.ok) { failed += 1; await response.body?.cancel() }
      }
      return { role, durations, ok, failed }
    }))
    const ms = results.flatMap(({ durations }) => durations).sort((a, b) => a - b)
    return { label, requests: ms.length, ok: results.reduce((n, user) => n + user.ok, 0),
      failed: results.reduce((n, user) => n + user.failed, 0),
      users: results.map(({ role, ok: succeeded, failed: errors }) => ({ role, ok: succeeded, failed: errors })),
      meanMs: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(1),
      medianMs: +ms[Math.floor(ms.length * 0.5)].toFixed(1),
      p95Ms: +ms[Math.ceil(ms.length * 0.95) - 1].toFixed(1), maxMs: +ms.at(-1).toFixed(1) }
  }
  const cold = await run('cold application cache; same filter')
  const warm = await run('warm application cache; same filter')
  const countryOptionsResponse = await fetch(base + '/api/retail/dashboard/options?field=country', { headers: { cookie } })
  const productOptionsResponse = await fetch(base + '/api/retail/dashboard/options?field=product', { headers: { cookie } })
  if (!countryOptionsResponse.ok || !productOptionsResponse.ok) throw new Error('Dashboard filter options unavailable')
  const countryOptions = (await countryOptionsResponse.json()).options
  const productOptions = (await productOptionsResponse.json()).options
  if (countryOptions.length < 2 || !productOptions.length) throw new Error('Dashboard filter options are insufficient for distinct-filter benchmark')
  const filters = [
    { query: '?country=' + encodeURIComponent(countryOptions[0]), expectedFilters: { country: countryOptions[0] } },
    { query: '?country=' + encodeURIComponent(countryOptions[1]), expectedFilters: { country: countryOptions[1] } },
    { query: '?product=' + encodeURIComponent(productOptions[0]), expectedFilters: { product: productOptions[0] } },
    { query: '?from=2010-12-01&to=2011-01-31', expectedFilters: { from: '2010-12-01', to: '2011-01-31' } },
    { query: '?country=' + encodeURIComponent(countryOptions[0]) + '&product=' + encodeURIComponent(productOptions[0]),
      expectedFilters: { country: countryOptions[0], product: productOptions[0] } },
  ]
  const distinctCold = await run('cold application cache; distinct country filters', (index) =>
    filters[index])
  const distinctWarm = await run('warm application cache; distinct country filters', (index) =>
    filters[index])
  const check = new pg.Client({ connectionString: env.RETAIL_READ_DATABASE_URL, statement_timeout: 5000 })
  await check.connect()
  const after = (await check.query('SELECT temp_bytes, temp_files, blks_read, blks_hit FROM pg_stat_database WHERE datname = current_database()')).rows[0]
  await check.end()
  const statementTimeoutErrors = logs.filter((line) => /statement timeout|canceling statement due to statement timeout|57014/i.test(line)).length
  console.log(JSON.stringify({ cold, warm, distinctCold, distinctWarm, statementTimeoutErrors,
    postgresDelta: Object.fromEntries(Object.keys(before).map((k) => [k, Number(after[k]) - Number(before[k])])),
    note: 'PostgreSQL shared buffers were not flushed; cold means empty process-local Dashboard result cache.' }, null, 2))
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolveExit) => child.once('exit', resolveExit))
    child.kill()
    await exited
  }
  if (listener?.listening) await new Promise((resolveClose) => listener.close(resolveClose))
  if (temp) await rm(temp, { recursive: true, force: true })
  if (appDbName) {
    const cleanupUrl = new URL(appDatabaseAdminUrl)
    cleanupUrl.pathname = '/postgres'
    const cleanup = new pg.Client({ connectionString: cleanupUrl.toString() })
    try {
      await cleanup.connect()
      await cleanup.query(`DROP DATABASE IF EXISTS "${appDbName}" WITH (FORCE)`)
    } finally { await cleanup.end().catch(() => {}) }
  }
}
