import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import dotenv from '../mcp-server/node_modules/dotenv/lib/main.js'
import { loadMapping } from '../mcp-server/src/mapping.js'

const directory = dirname(fileURLToPath(import.meta.url))
const require = createRequire(resolve(directory, '../mcp-server/package.json'))
const { Client } = require('pg')
const rootEnv = dotenv.parse(await readFile(resolve(directory, '../.env'), 'utf8'))
const mcpEnv = dotenv.parse(await readFile(resolve(directory, '../mcp-server/.env'), 'utf8'))
const adminUrl = new URL(rootEnv.DATABASE_URL || '')
const mcpUrl = new URL(mcpEnv.MCP_DATABASE_URL || '')
if (!['127.0.0.1', 'localhost', '::1'].includes(adminUrl.hostname) || adminUrl.port !== '5433' ||
    adminUrl.pathname !== '/querypilot') throw new Error('Database owner URL must target the local QueryPilot instance on port 5433.')
if (mcpUrl.hostname !== adminUrl.hostname || mcpUrl.port !== adminUrl.port) throw new Error('MCP test login must target the same local PostgreSQL instance.')
const sourceUrl = new URL(adminUrl)
sourceUrl.pathname = '/querypilot_retail'
const mapping = await loadMapping(resolve(directory, 'mappings/online-retail-v1.2.1-rule-candidate.json'))

const recoveryName = 'querypilot_restore_verify_phase6'
const archiveDirectory = await mkdtemp(resolve(tmpdir(), 'querypilot-pg-restore-'))
const archivePath = resolve(archiveDirectory, 'querypilot_retail.dump')
const adminClient = new Client({ connectionString: (() => { const u = new URL(adminUrl); u.pathname = '/postgres'; u.search = ''; return u.toString() })() })
let recoveryCreated = false
let adminConnected = false
const containerArchive = '/tmp/querypilot_restore_verify_phase6.dump'

function runDocker(args, { stdin, stdout, env } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('docker', args, { env: env ? { ...process.env, ...env } : process.env,
      stdio: [stdin ? 'pipe' : 'ignore', stdout ? 'pipe' : 'ignore', 'pipe'] })
    let errorText = ''
    child.stderr.on('data', (chunk) => { errorText += chunk.toString() })
    if (stdin && child.stdin) stdin.pipe(child.stdin)
    let childClosed = false
    let outputFinished = !stdout
    const settle = () => {
      if (!childClosed || !outputFinished) return
      resolveRun()
    }
    if (stdout && child.stdout) {
      child.stdout.pipe(stdout)
      stdout.once('finish', () => { outputFinished = true; settle() })
    }
    child.on('error', () => rejectRun(new Error('Docker PostgreSQL utility could not be started.')))
    child.on('close', (code) => {
      if (code !== 0) return rejectRun(new Error(`PostgreSQL utility failed with exit code ${code}; details suppressed.`))
      childClosed = true
      settle()
    })
  })
}

try {
  await adminClient.connect()
  adminConnected = true
  const source = new Client({ connectionString: sourceUrl.toString() })
  await source.connect()
  const { rows: [sourceConstraintRow] } = await source.query(`SELECT count(*)::text AS constraints
    FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace
    WHERE n.nspname IN ('retail_data','retail_audit')`)
  await source.end()
  const exists = await adminClient.query(`SELECT pg_get_userbyid(datdba) = current_user AS owned
    FROM pg_database WHERE datname = $1`, [recoveryName])
  if (exists.rowCount && !exists.rows[0].owned) throw new Error('Recovery database already exists and is not owned by this setup role; refusing to overwrite it.')
  if (exists.rowCount) await adminClient.query(`DROP DATABASE ${recoveryName} WITH (FORCE)`)
  await adminClient.query(`CREATE DATABASE ${recoveryName}`)
  recoveryCreated = true

  const dbUser = decodeURIComponent(sourceUrl.username)
  const password = decodeURIComponent(sourceUrl.password)
  const pgArgs = ['exec', '-e', 'PGPASSWORD', 'querypilot-local-postgres']
  const dump = createWriteStream(archivePath, { flags: 'wx' })
  await runDocker([...pgArgs, 'pg_dump', '-h', '127.0.0.1', '-p', '5432', '-U', dbUser, '-d', 'querypilot_retail', '--format=custom', '--no-owner'], { stdout: dump, env: { PGPASSWORD: password } })
  await runDocker(['cp', archivePath, `querypilot-local-postgres:${containerArchive}`])
  await runDocker([...pgArgs, 'pg_restore', '--no-owner', '--exit-on-error', '-h', '127.0.0.1', '-p', '5432', '-U', dbUser, '-d', recoveryName, containerArchive], { env: { PGPASSWORD: password } })

  const restoredUrl = new URL(sourceUrl)
  restoredUrl.pathname = `/${recoveryName}`
  const restored = new Client({ connectionString: restoredUrl.toString() })
  await restored.connect()
  let metrics
  try {
    const { rows: [facts] } = await restored.query(`SELECT count(*)::text AS invoice_lines,
      (SELECT count(*)::text FROM retail_data.products) AS products,
      sum(gross)::numeric(20,4)::text AS gross,
      sum(returns)::numeric(20,4)::text AS returns,
      count(DISTINCT sale_id)::text AS orders,
      count(DISTINCT return_id)::text AS return_transactions
      FROM retail_data.analytics_v1_2_1_dev`)
    const { rows: [structure] } = await restored.query(`SELECT
      to_regclass('retail_data.operational_products') IS NOT NULL AS catalog_exists,
      to_regclass('retail_audit.form_events') IS NOT NULL AS audit_exists`)
    const { rows: [constraintRow] } = await restored.query(`SELECT count(*)::text AS constraints
      FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace
      WHERE n.nspname IN ('retail_data','retail_audit')`)
    const { rows: [privileges] } = await restored.query(`SELECT
      has_table_privilege('querypilot_mcp_login','retail_data.analytics_v1_2_1_dev','SELECT') AS mcp_view_select,
      has_table_privilege('querypilot_mcp_login','retail_data.analytics_v1_2_1_dev','INSERT') AS mcp_view_insert,
      has_table_privilege('querypilot_mcp_login','retail_data.operational_products','INSERT') AS mcp_catalog_insert,
      has_table_privilege('querypilot_mcp_login','retail_audit.form_events','SELECT') AS mcp_audit_select,
      has_column_privilege('querypilot_retail_writer_login','retail_data.operational_products','display_name','INSERT') AS writer_catalog_insert,
      has_table_privilege('querypilot_retail_writer_login','retail_data.operational_products','DELETE') AS writer_catalog_delete,
      has_table_privilege('querypilot_retail_writer_login','retail_data.invoice_lines','UPDATE') AS writer_historical_update,
      has_column_privilege('querypilot_retail_writer_login','retail_audit.form_events','dataset_id','INSERT') AS writer_audit_insert,
      has_table_privilege('querypilot_retail_writer_login','retail_audit.form_events','SELECT') AS writer_audit_select`)
    const mcpUrlForRestore = new URL(mcpUrl)
    mcpUrlForRestore.pathname = `/${recoveryName}`
    const mcp = new Client({ connectionString: mcpUrlForRestore.toString() })
    await mcp.connect()
    let mappedObjects = 0
    try {
      for (const object of mapping.approvedObjects) {
        const { rows } = await mcp.query(`SELECT column_name FROM information_schema.columns
          WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position`, [object.schema, object.name])
        if (JSON.stringify(rows.map(({ column_name }) => column_name)) !== JSON.stringify(object.columns)) {
          throw new Error(`Restored MCP object does not match mapping ${object.schema}.${object.name}.`)
        }
        await mcp.query(`SELECT * FROM "${object.schema}"."${object.name}" LIMIT 0`)
        mappedObjects += 1
      }
    } finally { await mcp.end() }
    if (facts.invoice_lines !== '541909' || facts.products !== '5749' || facts.gross !== '10666684.5440' ||
        facts.returns !== '896812.4900' || facts.orders !== '20002' || facts.return_transactions !== '3837' ||
        !structure.catalog_exists || !structure.audit_exists ||
        constraintRow.constraints !== sourceConstraintRow.constraints || !privileges.mcp_view_select ||
        privileges.mcp_view_insert || privileges.mcp_catalog_insert || privileges.mcp_audit_select ||
        !privileges.writer_catalog_insert || privileges.writer_catalog_delete || privileges.writer_historical_update ||
        !privileges.writer_audit_insert || !privileges.writer_audit_select) {
      throw new Error(`Restored checks did not match: ${JSON.stringify({ facts, structure, constraintRow, privileges })}`)
    }
    const readonlyUrl = new URL(mcpUrl)
    readonlyUrl.pathname = `/${recoveryName}`
    const readonlyMcp = new Client({ connectionString: readonlyUrl.toString() })
    await readonlyMcp.connect()
    try {
      const readable = await readonlyMcp.query('SELECT count(*)::text AS rows FROM retail_data.analytics_v1_2_1_dev')
      if (readable.rows[0].rows !== '541909') throw new Error('Restricted MCP login could not read the restored approved projection.')
      await readonlyMcp.query('BEGIN READ ONLY')
      let writeDenied = false
      try { await readonlyMcp.query("INSERT INTO retail_data.operational_products(stock_code,display_name) VALUES ('PHASE6_PROBE','probe')") }
      catch { writeDenied = true }
      await readonlyMcp.query('ROLLBACK')
      if (!writeDenied) throw new Error('MCP role was able to write to the restored operational catalog.')
    } finally { await readonlyMcp.end() }
    metrics = { ...facts, ...structure, restoredConstraints: constraintRow.constraints,
      mcpMappingObjects: mappedObjects, ...privileges, mcpReadRows: '541909', mcpWriteDenied: true }
  } finally { await restored.end() }
  console.log(JSON.stringify({ source: 'querypilot_retail', recovery: recoveryName, backupFormat: 'custom', metrics, cleanup: 'verified database and archive removed' }))
} finally {
  if (!adminConnected) await adminClient.connect().then(() => { adminConnected = true }).catch(() => {})
  if (adminConnected && recoveryCreated) {
    await adminClient.query(`DROP DATABASE IF EXISTS ${recoveryName} WITH (FORCE)`).catch((error) => {
      console.error(`Temporary recovery database cleanup failed (${error.code || error.name}).`)
    })
  }
  if (adminConnected) await adminClient.end().catch(() => {})
  await runDocker(['exec', 'querypilot-local-postgres', 'rm', '-f', containerArchive]).catch(() => {})
  await rm(archiveDirectory, { recursive: true, force: true })
}
