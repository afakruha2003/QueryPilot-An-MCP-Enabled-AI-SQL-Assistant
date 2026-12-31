import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { connectDatabaseMcp } from './mcp-server/src/client.js'
import { loadMapping } from './mcp-server/src/mapping.js'
import { validateReadOnlySql } from './mcp-server/src/sql-policy.js'
import { generateRetailResponsePlan } from './backend/src/services/assistant/query-planner.js'
import { prepareAssistantQuestion, executeAssistantQuery } from './backend/src/services/assistant/assistant.js'

const require = createRequire(resolve('mcp-server/package.json'))
const { Client } = require('pg')
const mappingPath = resolve('database/mappings/synthetic-retail-v1.json')
const mapping = await loadMapping(mappingPath)
const question = 'How many distinct paid orders are there?'
const url = new URL(process.env.MCP_DATABASE_URL)
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Local PostgreSQL required.')
url.pathname = '/querypilot_retail_synthetic'

const { client: mcp } = await connectDatabaseMcp({
  command: process.execPath,
  args: ['src/server.js'],
  cwd: resolve('mcp-server'),
  env: {
    MCP_DATABASE_URL: url.href,
    MCP_MAPPING_PATH: mappingPath,
    RETAIL_ACTIVATION_FILE: '',
    MCP_QUERY_TIMEOUT_MS: '3000',
  },
})

async function readDirectly(sql) {
  const validated = validateReadOnlySql(sql, mapping)
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 3000, statement_timeout: 3000 })
  await db.connect()
  try {
    await db.query('BEGIN READ ONLY')
    const { rows } = await db.query('SELECT * FROM (' + validated.sql + ') AS evaluation_result LIMIT 50')
    return rows
  } finally {
    await db.end()
  }
}

try {
  const discovery = await mcp.callTool({ name: 'list_tables', arguments: {} })
  const schema = discovery.structuredContent
  if (discovery.isError || schema?.datasetId !== mapping.datasetId ||
      schema.mappingVersion !== mapping.version || schema.databaseName !== 'querypilot_retail_synthetic') {
    throw new Error('Unexpected MCP schema or database.')
  }

  const fileViews = mapping.approvedObjects.map(({ schema, name, columns }) => ({ schema, name, columns }))
  const mcpViews = fileViews.map(({ schema: namespace, name }) => {
    const table = schema.tables.find((entry) => entry.schema === namespace && entry.name === name)
    if (!table) throw new Error('Approved view missing from MCP discovery: ' + name)
    return { schema: namespace, name, columns: table.columns }
  })
  const schemaOnly = { question, datasetId: mapping.datasetId, mappingVersion: mapping.version, businessMetrics: [] }
  const modes = [
    { name: 'schema-only', input: schemaOnly, context: { approvedObjects: fileViews }, execute: readDirectly },
    { name: 'mcp-without-mapping', input: schemaOnly, context: { approvedObjects: mcpViews }, execute: (sql) => executeAssistantQuery(schemaOnly, sql, mcp).then(({ rows }) => rows) },
    { name: 'mcp-with-mapping', input: await prepareAssistantQuestion(question, mcp), context: mapping, execute: (sql) => executeAssistantQuery(schemaOnly, sql, mcp).then(({ rows }) => rows) },
  ]

  const selectedMode = process.argv[2]
  if (selectedMode && !modes.some((mode) => mode.name === selectedMode)) throw new Error('Unknown evaluation mode.')

  for (const mode of modes) {
    if (selectedMode && mode.name !== selectedMode) continue
    const started = performance.now()
    try {
      const plan = await generateRetailResponsePlan(mode.input, mode.context)
      const result = plan.kind === 'query' ? await mode.execute(plan.sql) : plan.message
      console.log(JSON.stringify({ mode: mode.name, dataset: mapping.datasetId, question, expected: 6, result, kind: plan.kind, milliseconds: Math.round(performance.now() - started) }))
    } catch (error) {
      const detail = /^(Gemini |The retail |The assistant )/.test(error.message)
        ? error.message
        : error instanceof SyntaxError ? 'Gemini response could not be parsed as JSON.' : undefined
      console.log(JSON.stringify({ mode: mode.name, kind: 'error', error: error.code ?? error.name, detail, milliseconds: Math.round(performance.now() - started) }))
    }
  }
} finally {
  await mcp.close()
}

