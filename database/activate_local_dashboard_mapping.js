import dotenv from 'dotenv'
import pg from '../mcp-server/node_modules/pg/lib/index.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMapping } from '../mcp-server/src/mapping.js'
import { createDashboardAdapter } from '../mcp-server/src/dashboard-adapter.js'

const directory = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: resolve(directory, '.env.local') })
dotenv.config({ path: resolve(directory, '..', 'mcp-server', '.env') })
dotenv.config({ path: resolve(directory, '..', '.env') })
const mappingPath = resolve(directory, 'mappings/online-retail-v1.1.0-rule-candidate.json')
const runtimeDirectory = resolve(directory, 'runtime')
const mapping = await loadMapping(mappingPath)
if (mapping.approvalStatus !== 'development-approved' ||
    mapping.decisionState?.formalStakeholderApproval !== 'pending') {
  throw new Error('Expected a local development mapping with formal stakeholder approval pending.')
}

const ownerUrl = process.env.RETAIL_IMPORT_DATABASE_URL
if (!ownerUrl) throw new Error('The local database owner connection is not configured.')
const host = new URL(ownerUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase()
if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error('This development activation script is restricted to loopback PostgreSQL.')
}

const { sql, config } = createDashboardAdapter(mapping)
await mkdir(runtimeDirectory, { recursive: true })
const analyticsPath = resolve(runtimeDirectory, 'online-retail-v1.1.0-analytics.json')
const browsePath = resolve(runtimeDirectory, 'online-retail-v1.1.0-browse.json')
const profilePath = resolve(runtimeDirectory, 'online-retail-local-v1.1.0-dev.json')
const activationPath = process.env.RETAIL_ACTIVATION_FILE || resolve(runtimeDirectory, 'activation.json')
await writeFile(analyticsPath, JSON.stringify(config, null, 2) + '\n')
await writeFile(browsePath, JSON.stringify({
  datasetId: mapping.datasetId,
  version: mapping.version,
  label: 'Online Retail demonstration data (local development)',
  schema: 'retail_data',
  view: 'browse_v1',
  key: 'stable_line_id',
  columns: { invoice: 'invoice_code', product: 'product_name', date: 'invoice_date', country: 'market' },
}, null, 2) + '\n')
await writeFile(profilePath, JSON.stringify({
  datasetId: mapping.datasetId,
  version: mapping.version,
  label: 'Online Retail demonstration data (local development; formal approval pending)',
  readUrlEnv: 'RETAIL_READ_DATABASE_URL',
  browsePath: './online-retail-v1.1.0-browse.json',
  analyticsPath: './online-retail-v1.1.0-analytics.json',
  mcpDatabaseUrlEnv: 'MCP_DATABASE_URL',
  mcpMappingPath: '../mappings/online-retail-v1.1.0-rule-candidate.json',
}, null, 2) + '\n')

const { Client } = pg
const client = new Client({ connectionString: ownerUrl, application_name: 'querypilot-dev-dashboard-activation' })
try {
  await client.connect()
  const { rows: [identity] } = await client.query(
    `SELECT current_database() AS database_name,
            pg_catalog.has_schema_privilege(current_user, 'retail_data', 'CREATE') AS can_create_view,
            pg_catalog.pg_has_role(current_user, 'querypilot_browse_readonly', 'MEMBER') AS can_grant_browse,
            pg_catalog.pg_has_role(current_user, 'querypilot_mcp_readonly', 'MEMBER') AS can_grant_mcp`
  )
  if (identity.database_name !== 'querypilot_retail' || !identity.can_create_view || !identity.can_grant_browse || !identity.can_grant_mcp) {
    throw new Error('The configured local owner lacks the expected database/schema/view-grant privileges.')
  }
  await client.query('BEGIN')
  const existence = await client.query('SELECT to_regclass($1) AS existing', ['retail_data.' + config.view])
  if (existence.rows[0].existing) throw new Error('The versioned analytics view already exists; refusing to replace it.')
  await client.query(sql)
  await client.query(`GRANT SELECT ON ${JSON.stringify(config.schema)}.${JSON.stringify(config.view)} TO querypilot_browse_readonly`)
  await client.query(`GRANT SELECT ON ${JSON.stringify(config.schema)}.${JSON.stringify(config.view)} TO querypilot_mcp_readonly`)
  await client.query('COMMENT ON VIEW retail_data.analytics_v1_1_0_dev IS $comment$Generated from semantic mapping ' + mapping.version + '; local development only; returns and net sales intentionally unavailable.$comment$')
  await client.query('COMMIT')
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  throw error
} finally {
  await client.end()
}

const command = {
  requestId: 'local-dev-v110-' + Date.now().toString(36),
  action: 'activate',
  profile: 'online-retail-local-v1.1.0-dev.json',
}
await writeFile(activationPath, JSON.stringify(command, null, 2) + '\n')
console.log('Generated versioned local Dashboard adapter and requested local MCP/Backend activation:', mapping.version)
