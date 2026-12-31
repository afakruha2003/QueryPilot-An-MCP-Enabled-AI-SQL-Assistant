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
const suite = JSON.parse(await readFile('database/evaluation/ac02-retail-questions-v1.json', 'utf8'))
const retryCases = new Set(["synthetic-18/schema-only","synthetic-18/mcp-with-mapping","synthetic-19/schema-only","synthetic-19/mcp-without-mapping","synthetic-19/mcp-with-mapping","synthetic-20/schema-only","synthetic-20/mcp-without-mapping","synthetic-20/mcp-with-mapping","synthetic-21/schema-only","synthetic-21/mcp-without-mapping","synthetic-21/mcp-with-mapping","synthetic-23/schema-only","synthetic-23/mcp-without-mapping","synthetic-23/mcp-with-mapping"])
const datasets = [
  {
    database: 'querypilot_retail_synthetic',
    mappingFile: 'synthetic-retail-v1.json',
    ids: ['synthetic-18', 'synthetic-19', 'synthetic-20', 'synthetic-21', 'synthetic-23'],
  },
]

for (const dataset of datasets) {
  const mappingPath = resolve('database/mappings', dataset.mappingFile)
  const mapping = await loadMapping(mappingPath)
  const { ids } = dataset
  const url = new URL(process.env.MCP_DATABASE_URL)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Local PostgreSQL required.')
  url.pathname = '/' + dataset.database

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
        schema.mappingVersion !== mapping.version || schema.databaseName !== dataset.database) {
      throw new Error('Unexpected MCP schema or database.')
    }

    const fileViews = mapping.approvedObjects.map(({ schema, name, columns }) => ({ schema, name, columns }))
    const mcpViews = fileViews.map(({ schema: namespace, name }) => {
      const table = schema.tables.find((entry) => entry.schema === namespace && entry.name === name)
      if (!table) throw new Error('Approved view missing from MCP discovery: ' + name)
      return { schema: namespace, name, columns: table.columns }
    })
    retryBatch: for (const id of ids) {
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
      if (!retryCases.has(id + '/' + mode.name)) continue
        await new Promise((resolve) => setTimeout(resolve, 4000))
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
          if (detail?.includes('HTTP 429')) {
            console.error('Gemini is still rate limiting. Stopped this run early.')
            process.exitCode = 2
            break retryBatch
          }
        }
      }
    }
  } finally {
    await mcp.close()
  }
}


