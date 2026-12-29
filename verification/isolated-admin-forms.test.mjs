import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import net from 'node:net'
import dotenv from 'dotenv'
import pg from 'pg'

const root = resolve(import.meta.dirname, '..')
dotenv.config({ path: join(root, '.env') })
const env = process.env
const required = ['DATABASE_URL', 'BOOTSTRAP_ADMIN_USERNAME', 'BOOTSTRAP_ADMIN_PASSWORD', 'FRONTEND_ORIGIN']
for (const key of required) if (!env[key]) throw new Error(`Missing required local setting: ${key}`)

const suffix = randomBytes(4).toString('hex')
const appDb = `qp_test_app_${suffix}`
const retailDb = `qp_test_retail_${suffix}`
const readRole = `qp_read_${suffix}`
const writerRole = `qp_write_${suffix}`
const readPassword = randomBytes(16).toString('hex')
const writerPassword = randomBytes(16).toString('hex')
const appAdmin = new pg.Client({ connectionString: env.DATABASE_URL })
const adminUrl = new URL(env.DATABASE_URL)
const appUrl = new URL(env.DATABASE_URL)
const retailUrl = new URL(env.DATABASE_URL)
appUrl.pathname = `/${appDb}`
retailUrl.pathname = `/${retailDb}`
let retailAdmin
let child
let temp
let createdApp = false
let createdRetail = false
let createdReadRole = false
let createdWriterRole = false
const results = []

const qid = (value) => '"' + value.replaceAll('"', '""') + '"'
const urlFor = (role, password) => {
  const value = new URL(retailUrl)
  value.username = role
  value.password = password
  return value.toString()
}
async function test(name, work) {
  try {
    await work()
    results.push({ name, status: 'PASS' })
  } catch (error) {
    results.push({ name, status: 'FAIL', detail: error?.message ?? String(error) })
  }
}
async function pickPort() {
  const listener = net.createServer()
  await new Promise((resolveListen, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolveListen))
  const port = listener.address().port
  await new Promise((resolveClose) => listener.close(resolveClose))
  return port
}
async function waitHealth(url) {
  const until = Date.now() + 15_000
  while (Date.now() < until) {
    try { if ((await fetch(url + '/api/health')).ok) return } catch {}
    await new Promise((resolveWait) => setTimeout(resolveWait, 150))
  }
  throw new Error('Isolated Backend did not become healthy')
}

let base
let origin
let adminCookie
let adminUser
let employee
let employeeCookie
let formRecord
let setup

try {
  await appAdmin.connect()
  const existing = await appAdmin.query('SELECT datname FROM pg_database WHERE datname = ANY($1)', [[appDb, retailDb]])
  assert.equal(existing.rowCount, 0)
  await appAdmin.query(`CREATE DATABASE ${qid(appDb)}`)
  createdApp = true
  await appAdmin.query(`CREATE DATABASE ${qid(retailDb)}`)
  createdRetail = true

  setup = spawnSync(process.execPath, ['backend/src/setup.js'], {
    cwd: root,
    env: { ...env, DATABASE_URL: appUrl.toString() },
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.equal(setup.status, 0, 'isolated application schema setup failed')

  await appAdmin.query(
    `CREATE ROLE ${qid(readRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${readPassword}'`,
  )
  createdReadRole = true
  await appAdmin.query(
    `CREATE ROLE ${qid(writerRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${writerPassword}'`,
  )
  createdWriterRole = true
  await appAdmin.query(`GRANT CONNECT ON DATABASE ${qid(retailDb)} TO ${qid(readRole)}, ${qid(writerRole)}`)

  retailAdmin = new pg.Client({ connectionString: retailUrl.toString() })
  await retailAdmin.connect()
  await retailAdmin.query(`
    CREATE SCHEMA retail_data;
    CREATE SCHEMA retail_audit;
    CREATE TABLE retail_data.operational_products (
      catalog_id text GENERATED ALWAYS AS (stock_code) STORED PRIMARY KEY,
      stock_code text NOT NULL UNIQUE,
      display_name text NOT NULL,
      amount_cents integer,
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      CHECK (stock_code = btrim(stock_code) AND stock_code <> '' AND char_length(stock_code) <= 120),
      CHECK (display_name = btrim(display_name) AND display_name <> '' AND char_length(display_name) <= 120)
    );
    CREATE FUNCTION retail_data.test_guard_product() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.stock_code IS DISTINCT FROM OLD.stock_code THEN
        RAISE EXCEPTION 'immutable test key' USING ERRCODE = '23514';
      END IF;
      IF TG_OP = 'INSERT' THEN NEW.revision := 1; ELSE NEW.revision := OLD.revision + 1; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_guard_product BEFORE INSERT OR UPDATE ON retail_data.operational_products
      FOR EACH ROW EXECUTE FUNCTION retail_data.test_guard_product();
    CREATE VIEW retail_data.browse_v1 AS
      SELECT stock_code::text AS invoice, display_name::text AS product FROM retail_data.operational_products;
    CREATE VIEW retail_data.analytics_v1 AS
      SELECT stock_code::text AS line_id, (COALESCE(amount_cents, 0)::numeric / 100)::numeric(14,2) AS gross,
             stock_code::text AS sale_id, DATE '2024-01-01' AS date, 'Testland'::text AS country,
             display_name::text AS product, 1::numeric AS sale_units, stock_code::text AS product_identifier,
             true AS merchandise_ranking_eligible
      FROM retail_data.operational_products;
    CREATE TABLE retail_audit.form_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      dataset_id text NOT NULL, mapping_version text NOT NULL,
      actor_id bigint NOT NULL, actor_username text NOT NULL,
      action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(), old_values jsonb, new_values jsonb
    );
    CREATE FUNCTION retail_audit.reject_rollback_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.target_id = 'ROLLBACK-TEST' THEN RAISE EXCEPTION 'induced audit failure'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_reject_audit BEFORE INSERT ON retail_audit.form_events
      FOR EACH ROW EXECUTE FUNCTION retail_audit.reject_rollback_test();
  `)
  await retailAdmin.query(`GRANT USAGE ON SCHEMA retail_data TO ${qid(readRole)}, ${qid(writerRole)}`)
  await retailAdmin.query(`GRANT USAGE ON SCHEMA retail_audit TO ${qid(writerRole)}`)
  await retailAdmin.query(`GRANT SELECT ON retail_data.browse_v1 TO ${qid(readRole)}`)
  await retailAdmin.query(`GRANT SELECT ON retail_data.analytics_v1 TO ${qid(readRole)}`)
  await retailAdmin.query(`GRANT SELECT (catalog_id,stock_code,display_name,amount_cents,revision), INSERT (stock_code,display_name,amount_cents), UPDATE (stock_code,display_name,amount_cents,revision) ON retail_data.operational_products TO ${qid(writerRole)}`)
  await retailAdmin.query(`GRANT SELECT, INSERT ON retail_audit.form_events TO ${qid(writerRole)}`)

  temp = await mkdtemp(join(tmpdir(), `querypilot-isolated-forms-${suffix}-`))
  const datasetId = `formtest-${suffix}`
  const version = 'test-v1'
  const browsePath = join(temp, 'browse.json')
  const analyticsPath = join(temp, 'analytics.json')
  const formsPath = join(temp, 'forms.json')
  await writeFile(browsePath, JSON.stringify({
    datasetId, version, label: 'Disposable Forms Test', schema: 'retail_data', view: 'browse_v1', key: 'invoice',
    columns: { invoice: 'invoice', product: 'product' },
  }))
  await writeFile(analyticsPath, JSON.stringify({
    datasetId, version, schema: 'retail_data', view: 'analytics_v1', currency: 'CAD', productRanking: 'gross',
    columns: { gross: 'gross', saleId: 'sale_id', date: 'date', country: 'country', product: 'product',
      saleUnits: 'sale_units', productIdentifier: 'product_identifier',
      merchandiseRankingEligible: 'merchandise_ranking_eligible' },
  }))
  await writeFile(formsPath, JSON.stringify({
    datasetId, version, forms: [{
      id: 'catalog', label: 'Product catalog', schema: 'retail_data', table: 'operational_products',
      key: 'catalog_id', versionColumn: 'revision', fields: [
        { column: 'stock_code', label: 'Stock code', type: 'text', required: true, maxLength: 120 },
        { column: 'display_name', label: 'Display name', type: 'text', required: true, maxLength: 120 },
        { column: 'amount_cents', label: 'Amount cents', type: 'integer' },
      ],
    }],
  }))

  const port = await pickPort()
  base = `http://127.0.0.1:${port}`
  origin = new URL(env.FRONTEND_ORIGIN).origin
  const serverEnv = {
      ...env,
      DATABASE_URL: appUrl.toString(), PORT: String(port), API_HOST: '127.0.0.1', FRONTEND_ORIGIN: origin,
      RETAIL_BROWSE_CONFIG: browsePath, RETAIL_READ_DATABASE_URL: urlFor(readRole, readPassword),
      RETAIL_FORMS_CONFIG: formsPath, RETAIL_WRITE_DATABASE_URL: urlFor(writerRole, writerPassword),
      RETAIL_ANALYTICS_CONFIG: analyticsPath, RETAIL_ACTIVATION_FILE: '', GEMINI_API_KEY: '',
    }
  child = spawn(process.execPath, ['backend/src/server.js'], {
    cwd: root,
    env: serverEnv,
    stdio: 'ignore',
  })
  await waitHealth(base)

  const request = async (path, { method = 'GET', body, cookie, useOrigin = true } = {}) => {
    const headers = {}
    if (useOrigin) headers.Origin = origin
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = response.status === 204 ? '' : await response.text()
    let data
    try { data = text ? JSON.parse(text) : undefined } catch { data = text }
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0], text }
  }
  const login = async (username, password) => request('/api/auth/login', {
    method: 'POST', body: { username, password },
  })

  await test('isolated API boot and unauthenticated denial', async () => {
    assert.equal((await request('/api/retail/forms')).status, 401)
    const result = await login(env.BOOTSTRAP_ADMIN_USERNAME, env.BOOTSTRAP_ADMIN_PASSWORD)
    assert.equal(result.status, 200)
    adminCookie = result.cookie
    adminUser = result.data.user
    assert.equal(adminUser.role, 'admin')
  })
  await test('Admin Forms config loads and is dataset/version bound', async () => {
    const result = await request('/api/retail/forms', { cookie: adminCookie })
    assert.equal(result.status, 200)
    assert.equal(result.data.dataset.id, datasetId)
    assert.equal(result.data.dataset.version, version)
    assert.equal(result.data.forms.length, 1)
  })
  await test('Employee account and RBAC denial', async () => {
    const employeeName = `test_${suffix}`
    const employeePassword = randomBytes(18).toString('hex')
    const created = await request('/api/employees', {
      method: 'POST', cookie: adminCookie,
      body: { username: employeeName, fullName: 'Disposable Employee', password: employeePassword },
    })
    assert.equal(created.status, 201)
    employee = created.data.employee
    const loggedIn = await login(employeeName, employeePassword)
    assert.equal(loggedIn.status, 200)
    employeeCookie = loggedIn.cookie
    assert.equal((await request('/api/retail/forms', { cookie: employeeCookie })).status, 403)
    assert.equal((await request('/api/retail/audit', { cookie: employeeCookie })).status, 403)
    assert.equal((await request('/api/employees', { cookie: employeeCookie })).status, 403)
    assert.equal((await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: employeeCookie,
      body: { dataset: datasetId, configurationVersion: version, values: { stock_code: 'NOPE', display_name: 'Nope' } },
    })).status, 403)
  })
  await test('Valid Admin create/update and actor-attributed audit', async () => {
    const before = await request('/api/retail/dashboard', { cookie: adminCookie })
    assert.equal(before.status, 200)
    assert.equal(before.data.kpis.grossSales, '0')
    const created = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version,
        values: { stock_code: 'TEST-001', display_name: 'First name', amount_cents: '1250' } },
    })
    assert.equal(created.status, 201)
    formRecord = created.data.record
    assert.equal(formRecord.version, '1')
    const afterCreate = await request('/api/retail/dashboard', { cookie: adminCookie })
    assert.equal(afterCreate.status, 200)
    assert.equal(afterCreate.data.kpis.grossSales, '12.50')
    const updated = await request('/api/retail/forms/catalog/records/TEST-001', {
      method: 'PUT', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, recordVersion: formRecord.version,
        values: { stock_code: 'TEST-001', display_name: 'Updated name', amount_cents: '2750' } },
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.data.record.version, '2')
    const afterUpdate = await request('/api/retail/dashboard', { cookie: adminCookie })
    assert.equal(afterUpdate.status, 200)
    assert.equal(afterUpdate.data.kpis.grossSales, '27.50')
    const audit = await request('/api/retail/audit', { cookie: adminCookie })
    assert.equal(audit.status, 200)
    assert.equal(audit.data.events.length, 2)
    assert.ok(audit.data.events.every((event) => event.actorUsername === env.BOOTSTRAP_ADMIN_USERNAME))
    assert.ok(audit.data.events.some((event) => event.action === 'retail.updated'))
    assert.ok(!/password|token|password_hash/i.test(JSON.stringify(audit.data.events)))
  })
  await test('CSV export prefixes formula-like product text safely', async () => {
    const created = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version,
        values: { stock_code: 'TEST-CSV', display_name: '=1+1' } },
    })
    assert.equal(created.status, 201)
    const csv = await request('/api/retail/records.csv', { cookie: adminCookie })
    assert.equal(csv.status, 200)
    assert.match(csv.text, /"'=1\+1"/)
  })
  await test('Invalid, extra, duplicate, immutable, and stale form inputs are rejected', async () => {
    const invalid = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, values: { stock_code: 'BAD-1', display_name: '' } },
    })
    assert.equal(invalid.status, 400)
    const extra = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, values: { stock_code: 'BAD-2', display_name: 'Allowed', secret: 'extra' } },
    })
    assert.equal(extra.status, 400)
    const duplicate = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, values: { stock_code: 'TEST-001', display_name: 'Duplicate' } },
    })
    assert.equal(duplicate.status, 400)
    const immutable = await request('/api/retail/forms/catalog/records/TEST-001', {
      method: 'PUT', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, recordVersion: '2',
        values: { stock_code: 'CHANGED', display_name: 'Rejected' } },
    })
    assert.equal(immutable.status, 400)
    const stale = await request('/api/retail/forms/catalog/records/TEST-001', {
      method: 'PUT', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version, recordVersion: '1',
        values: { stock_code: 'TEST-001', display_name: 'Stale' } },
    })
    assert.equal(stale.status, 409)
  })
  await test('Concurrent Dashboard read and Admin Form commit leave no stale cached KPI', async () => {
    const [dashboardDuringWrite, updated] = await Promise.all([
      request('/api/retail/dashboard', { cookie: adminCookie }),
      request('/api/retail/forms/catalog/records/TEST-001', {
        method: 'PUT', cookie: adminCookie,
        body: { dataset: datasetId, configurationVersion: version, recordVersion: '2',
          values: { stock_code: 'TEST-001', display_name: 'Concurrent update', amount_cents: '3000' } },
      }),
    ])
    assert.equal(dashboardDuringWrite.status, 200)
    assert.equal(updated.status, 200)
    const afterCommit = await request('/api/retail/dashboard', { cookie: adminCookie })
    assert.equal(afterCommit.status, 200)
    assert.equal(afterCommit.data.kpis.grossSales, '30.00')
  })
  await test('Concurrent revision updates allow one winner and reject the stale writer', async () => {
    const versionBefore = '3'
    const updates = await Promise.all(['Concurrent A', 'Concurrent B'].map((display_name) => request(
      '/api/retail/forms/catalog/records/TEST-001', {
        method: 'PUT', cookie: adminCookie,
        body: { dataset: datasetId, configurationVersion: version, recordVersion: versionBefore,
          values: { stock_code: 'TEST-001', display_name } },
      },
    )))
    assert.deepEqual(updates.map(({ status }) => status).sort(), [200, 409])
  })
  await test('Audit failure rolls the catalog transaction back', async () => {
    const before = await request('/api/retail/dashboard', { cookie: adminCookie })
    const result = await request('/api/retail/forms/catalog/records', {
      method: 'POST', cookie: adminCookie,
      body: { dataset: datasetId, configurationVersion: version,
        values: { stock_code: 'ROLLBACK-TEST', display_name: 'Must roll back', amount_cents: '5000' } },
    })
    assert.equal(result.status, 500)
    const after = await request('/api/retail/dashboard', { cookie: adminCookie })
    assert.equal(after.status, 200)
    assert.equal(after.data.kpis.grossSales, before.data.kpis.grossSales)
    const { rows } = await retailAdmin.query(
      `SELECT (SELECT count(*) FROM retail_data.operational_products WHERE stock_code='ROLLBACK-TEST')::int AS products,
              (SELECT count(*) FROM retail_audit.form_events WHERE target_id='ROLLBACK-TEST')::int AS events`,
    )
    assert.deepEqual(rows[0], { products: 0, events: 0 })
  })
  await test('Session logout revokes access; Employee reset revokes old session', async () => {
    const reset = await request(`/api/employees/${employee.id}/password`, {
      method: 'POST', cookie: adminCookie, body: { password: randomBytes(18).toString('hex') },
    })
    assert.equal(reset.status, 204)
    assert.equal((await request('/api/auth/me', { cookie: employeeCookie })).status, 401)
    const loggedOut = await request('/api/auth/logout', { method: 'POST', cookie: adminCookie })
    assert.equal(loggedOut.status, 204)
    assert.equal((await request('/api/auth/me', { cookie: adminCookie })).status, 401)
  })
  await test('Expired idle session is denied', async () => {
    const loggedIn = await login(env.BOOTSTRAP_ADMIN_USERNAME, env.BOOTSTRAP_ADMIN_PASSWORD)
    assert.equal(loggedIn.status, 200)
    const rawToken = loggedIn.cookie.split('=')[1]
    const tokenHash = createHash('sha256').update(rawToken).digest('hex')
    const appClient = new pg.Client({ connectionString: appUrl.toString() })
    await appClient.connect()
    await appClient.query("UPDATE app.sessions SET last_activity=now()-interval '31 minutes' WHERE token_hash=$1", [tokenHash])
    await appClient.end()
    assert.equal((await request('/api/auth/me', { cookie: loggedIn.cookie })).status, 401)
  })
  await test('Existing Backend smoke suite passes on disposable app database', async () => {
    const smoke = spawnSync(process.execPath, ['backend/src/smoke-test.js'], {
      cwd: root, env: serverEnv, encoding: 'utf8', timeout: 120_000,
    })
    assert.equal(smoke.status, 0, 'backend smoke suite failed; stderr=' + (smoke.stderr || '').slice(-500))
  })

  for (const result of results) console.log(`${result.status} ${result.name}${result.detail ? ` :: ${result.detail}` : ''}`)
  console.log(`SUMMARY pass=${results.filter((item) => item.status === 'PASS').length} fail=${results.filter((item) => item.status === 'FAIL').length}`)
} finally {
  if (child && !child.killed) {
    child.kill('SIGTERM')
    await new Promise((resolveClose) => {
      if (child.exitCode !== null) return resolveClose()
      const timer = setTimeout(resolveClose, 3000)
      child.once('exit', () => { clearTimeout(timer); resolveClose() })
    })
  }
  if (retailAdmin) await retailAdmin.end().catch(() => {})
  await appAdmin.end().catch(() => {})
  if (createdRetail || createdApp || createdReadRole || createdWriterRole) {
    const cleanup = new pg.Client({ connectionString: env.DATABASE_URL })
    await cleanup.connect().catch(() => {})
    if (createdRetail) await cleanup.query(`DROP DATABASE IF EXISTS ${qid(retailDb)} WITH (FORCE)`).catch(() => {})
    if (createdApp) await cleanup.query(`DROP DATABASE IF EXISTS ${qid(appDb)} WITH (FORCE)`).catch(() => {})
    if (createdReadRole) await cleanup.query(`DROP ROLE IF EXISTS ${qid(readRole)}`).catch(() => {})
    if (createdWriterRole) await cleanup.query(`DROP ROLE IF EXISTS ${qid(writerRole)}`).catch(() => {})
    await cleanup.end().catch(() => {})
  }
  if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
}

if (results.some((item) => item.status === 'FAIL')) process.exitCode = 1
