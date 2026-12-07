import dotenv from 'dotenv'
import pg from '../mcp-server/node_modules/pg/lib/index.js'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMapping } from '../mcp-server/src/mapping.js'
import { createDashboardAdapter } from '../mcp-server/src/dashboard-adapter.js'

const directory = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: resolve(directory, '.env.local') })
dotenv.config({ path: resolve(directory, '..', 'mcp-server', '.env') })
dotenv.config({ path: resolve(directory, '..', '.env') })

const runtimeDirectory = resolve(directory, 'runtime')
const mappingPath = resolve(directory, 'mappings/online-retail-v1.2.1-rule-candidate.json')
const version = '1.2.1-rule-candidate'
const analyticsPath = resolve(runtimeDirectory, `online-retail-v${version}-analytics.json`)
const browsePath = resolve(runtimeDirectory, `online-retail-v${version}-browse.json`)
const profilePath = resolve(runtimeDirectory, `online-retail-local-v${version}-dev.json`)
const activationPath = process.env.RETAIL_ACTIVATION_FILE || resolve(runtimeDirectory, 'activation.json')
const mapping = await loadMapping(mappingPath)
if (mapping.version !== version || mapping.approvalStatus !== 'development-approved' ||
    mapping.decisionState?.formalStakeholderApproval !== 'pending') {
  throw new Error('Expected the versioned local-development mapping with formal approval pending.')
}

const ownerUrl = process.env.RETAIL_IMPORT_DATABASE_URL
const readUrl = process.env.RETAIL_READ_DATABASE_URL
const mcpUrl = process.env.MCP_DATABASE_URL
if (!ownerUrl || !readUrl || !mcpUrl) throw new Error('The local PostgreSQL role configuration is incomplete.')
for (const connectionString of [ownerUrl, readUrl, mcpUrl]) {
  const host = new URL(connectionString).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('Development activation is restricted to loopback PostgreSQL connections.')
  }
}
for (const path of [analyticsPath, browsePath, profilePath]) {
  if (await readFile(path, 'utf8').then(() => true, () => false)) {
    throw new Error('A versioned runtime profile already exists; refusing to overwrite it.')
  }
}

const { sql, labelsSql, config } = createDashboardAdapter(mapping)
if (!labelsSql) throw new Error('The mapping did not produce the required versioned label view.')
const { Client } = pg
const client = new Client({ connectionString: ownerUrl, application_name: 'querypilot-local-v1-2-1-activation' })
let committed = false
try {
  await client.connect()
  const { rows: [identity] } = await client.query(
    `SELECT current_database() AS database_name,
            pg_catalog.has_schema_privilege(current_user, 'retail_data', 'CREATE') AS can_create_view,
            pg_catalog.pg_has_role(current_user, 'querypilot_browse_readonly', 'MEMBER') AS can_grant_browse,
            pg_catalog.pg_has_role(current_user, 'querypilot_mcp_readonly', 'MEMBER') AS can_grant_mcp`,
  )
  if (identity.database_name !== 'querypilot_retail' || !identity.can_create_view ||
      !identity.can_grant_browse || !identity.can_grant_mcp) {
    throw new Error('The configured local owner lacks required database/view permissions.')
  }
  const names = [mapping.dashboardAdapter.view, mapping.dashboardAdapter.productLabelView]
  const { rows: existing } = await client.query(
    `SELECT name, to_regclass('retail_data.' || name) AS existing
     FROM unnest($1::text[]) AS name`, [names],
  )
  if (existing.some(({ existing: relation }) => relation !== null)) {
    throw new Error('A versioned view already exists; refusing to replace any existing database object.')
  }
  await client.query('BEGIN')
  await client.query(labelsSql)
  await client.query(sql)
  await client.query(`GRANT SELECT ON retail_data.${mapping.dashboardAdapter.productLabelView} TO querypilot_mcp_readonly`)
  await client.query(`GRANT SELECT ON retail_data.${mapping.dashboardAdapter.productLabelView} TO querypilot_browse_readonly`)
  await client.query(`GRANT SELECT ON retail_data.${mapping.dashboardAdapter.view} TO querypilot_mcp_readonly`)
  await client.query(`GRANT SELECT ON retail_data.${mapping.dashboardAdapter.view} TO querypilot_browse_readonly`)
  await client.query(
    `COMMENT ON VIEW retail_data.${mapping.dashboardAdapter.view} IS $comment$Generated from semantic mapping ${version}; local development financial-reversal assumption; formal stakeholder approval pending.$comment$`,
  )
  await client.query(
    `COMMENT ON VIEW retail_data.${mapping.dashboardAdapter.productLabelView} IS $comment$Versioned one-row-per-StockCode label candidates generated from the local source data; reviewed and candidate labels are distinguished.$comment$`,
  )
  const { rows: [integrity] } = await client.query(
    `SELECT (SELECT count(*) FROM retail_data.invoice_lines) AS source_lines,
            (SELECT count(*) FROM retail_data.${mapping.dashboardAdapter.view}) AS analytics_lines,
            (SELECT count(*) FROM (SELECT stock_code FROM retail_data.products GROUP BY stock_code) codes) AS product_code_groups,
            (SELECT count(*) FROM retail_data.${mapping.dashboardAdapter.productLabelView}) AS labels,
            (SELECT count(*) FROM (
              SELECT stock_code FROM retail_data.products GROUP BY stock_code
              EXCEPT SELECT product_identifier FROM retail_data.${mapping.dashboardAdapter.productLabelView}
            ) missing) AS missing_labels,
            (SELECT count(*) FROM (
              SELECT product_identifier FROM retail_data.${mapping.dashboardAdapter.productLabelView}
              GROUP BY product_identifier HAVING count(*) <> 1
            ) duplicated) AS duplicate_labels`,
  )
  if (Number(integrity.source_lines) !== Number(integrity.analytics_lines) ||
      Number(integrity.product_code_groups) !== Number(integrity.labels) ||
      Number(integrity.missing_labels) !== 0 || Number(integrity.duplicate_labels) !== 0) {
    throw new Error('The generated projections failed source-row or product-label cardinality validation.')
  }
  await client.query('COMMIT')
  committed = true
} catch (error) {
  if (!committed) await client.query('ROLLBACK').catch(() => {})
  throw error
} finally {
  await client.end()
}

await mkdir(runtimeDirectory, { recursive: true })
await writeFile(analyticsPath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
await writeFile(browsePath, JSON.stringify({
  datasetId: mapping.datasetId,
  version: mapping.version,
  label: 'Online Retail demonstration data (local development; formal approval pending)',
  schema: 'retail_data', view: 'browse_v1', key: 'stable_line_id',
  columns: { invoice: 'invoice_code', product: 'product_name', date: 'invoice_date', country: 'market' },
}, null, 2) + '\n', { flag: 'wx' })
await writeFile(profilePath, JSON.stringify({
  datasetId: mapping.datasetId, version: mapping.version,
  label: 'Online Retail demonstration data (local development; formal stakeholder approval pending)',
  readUrlEnv: 'RETAIL_READ_DATABASE_URL',
  browsePath: `./online-retail-v${version}-browse.json`,
  analyticsPath: `./online-retail-v${version}-analytics.json`,
  mcpDatabaseUrlEnv: 'MCP_DATABASE_URL',
  mcpMappingPath: `../mappings/online-retail-v${version}.json`,
}, null, 2) + '\n', { flag: 'wx' })

const command = { requestId: 'local-dev-v121-' + Date.now().toString(36), action: 'activate', profile: `online-retail-local-v${version}-dev.json` }
const pendingPath = activationPath + '.' + command.requestId + '.pending'
await writeFile(pendingPath, JSON.stringify(command, null, 2) + '\n', { flag: 'wx' })
await rename(pendingPath, activationPath)
console.log(`Created validated local development views and published the ${version} activation request; formal stakeholder approval remains pending.`)
