import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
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
const suite = JSON.parse(await readFile('database/evaluation/ac02-retail-questions-v1.json', 'utf8'))
const ids = ['synthetic-01', 'synthetic-02', 'synthetic-03', 'synthetic-04', 'synthetic-07', 'synthetic-08', 'synthetic-10', 'synthetic-14', 'synthetic-17', 'synthetic-22']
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
  for (const id of ids) {
    const test = suite.cases.find((item) => item.id === id)
    if (!test || test.datasetId !== mapping.datasetId) throw new Error('Unexpected evaluation case: ' + id)
    const { question } = test
    const schemaOnly = { question, datasetId: mapping.datasetId, mappingVersion: mapping.version, businessMetrics: [] }
    const modes = [
      { name: 'schema-only', context: { approvedObjects: fileViews }, execute: readDirectly },
      { name: 'mcp-without-mapping', context: { approvedObjects: mcpViews } },
      { name: 'mcp-with-mapping', context: mapping },
    ]

    for (const mode of modes) {
      const started = performance.now()
      const record = { id, mode: mode.name, dataset: mapping.datasetId, question, expected: test.expectedRows ?? test.expectedBehavior }
      try {
        const input = mode.context === mapping ? await prepareAssistantQuestion(question, mcp) : schemaOnly
        const plan = await generateRetailResponsePlan(input, mode.context)
        const result = plan.kind !== 'query'
          ? plan.message
          : mode.execute
            ? await mode.execute(plan.sql)
            : (await executeAssistantQuery(input, plan.sql, mcp)).rows
        console.log(JSON.stringify({ ...record, result, kind: plan.kind, milliseconds: Math.round(performance.now() - started) }))
      } catch (error) {
        const detail = /^(Gemini |The retail |The assistant )/.test(error.message)
          ? error.message
          : error instanceof SyntaxError ? 'Gemini response could not be parsed as JSON.' : undefined
        console.log(JSON.stringify({ ...record, kind: 'error', error: error.code ?? error.name, detail, milliseconds: Math.round(performance.now() - started) }))
      }
    }
  }
} finally {
  await mcp.close()
}


