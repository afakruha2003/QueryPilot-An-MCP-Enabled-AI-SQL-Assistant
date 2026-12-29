import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import dotenv from 'dotenv'
import { requestGemini } from '../../backend/src/services/assistant/gemini.js'
import { loadMapping } from '../../mcp-server/src/mapping.js'
import { validateReadOnlySql } from '../../mcp-server/src/sql-policy.js'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(join(root, 'mcp-server/package.json'))
const { Client: McpClient } = require('@modelcontextprotocol/client')
const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/client/stdio')
const pg = require('pg')
dotenv.config({ path: join(root, '.env') })
const mappingPath = resolve(root, 'database/mappings/synthetic-retail-v1.json')
const mapping = await loadMapping(mappingPath)
const databaseUrl = process.env.MCP_DATABASE_URL
if (!databaseUrl || !process.env.GEMINI_API_KEY) throw new Error('Configure local MCP_DATABASE_URL and GEMINI_API_KEY first.')
const syntheticUrl = new URL(databaseUrl)
syntheticUrl.pathname = '/querypilot_retail_synthetic'
const outputPath = resolve(process.argv[2] || 'database/evaluation/three-way-smoke-results.json')
const temp = await mkdtemp(join(tmpdir(), 'querypilot-three-way-smoke-'))
const structuralMappingPath = join(temp, 'mapping-without-business-semantics.json')
const structuralMapping = {
  ...mapping,
  businessMetrics: [], relationships: [],
  businessConcepts: [], supportedFilters: [], productRankings: [],
  currency: undefined, timestampSemantics: undefined,
}
await writeFile(structuralMappingPath, JSON.stringify(structuralMapping))
const question = 'What were total paid gross sales across the entire dataset?'
const expected = 521
const schema = mapping.dashboardAdapter.schema
const view = mapping.dashboardAdapter.view
const modes = [
  { id: 'llm-schema', mappingForPrompt: null },
  { id: 'llm-mcp-no-semantic', mappingForPrompt: null },
  { id: 'llm-mcp-semantic', mappingForPrompt: mapping },
]
const sessions = new Map()

async function connectMcp(mode, activeMappingPath) {
  const client = new McpClient({ name: `querypilot-evaluation-${mode}`, version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['src/server.js'], cwd: join(root, 'mcp-server'),
    env: { ...getDefaultEnvironment(), MCP_DATABASE_URL: syntheticUrl.toString(),
      MCP_MAPPING_PATH: activeMappingPath, MCP_QUERY_TIMEOUT_MS: '3000',
      MCP_MAX_PAGE_SIZE: '50', MCP_MAX_RESULT_ROWS: '1000', RETAIL_ACTIVATION_FILE: '' },
    stderr: 'pipe',
  })
  await client.connect(transport)
  sessions.set(mode, client)
  return client
}

async function getSchemaDescription() {
  const client = await connectMcp('llm-mcp-no-semantic', structuralMappingPath)
  const listed = (await client.callTool({ name: 'list_tables', arguments: {} })).structuredContent
  const described = (await client.callTool({ name: 'describe_table', arguments: { schema, table: view } })).structuredContent
  return { tables: listed.tables.map(({ schema: s, name, kind }) => ({ schema: s, name, kind })),
    view: described.table }
}

async function runMode(mode, schemaContext) {
  const started = performance.now()
  try {
    let context = schemaContext
    if (mode.id === 'llm-schema') {
      const db = new pg.Client({ connectionString: syntheticUrl.toString(), statement_timeout: 3000,
        application_name: 'querypilot-ac02-schema-only-smoke' })
      await db.connect()
      try {
        const columns = await db.query(
          `SELECT column_name, data_type FROM information_schema.columns
           WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position`, [schema, view],
        )
        context = { schema, view, columns: columns.rows }
        const sql = await generateSql(mode, context)
        const approved = validateReadOnlySql(sql, mapping)
        await db.query('BEGIN READ ONLY')
        const result = await db.query(approved.sql)
        await db.query('COMMIT')
        return summarize(mode.id, sql, result.rows, performance.now() - started)
      } finally { await db.end() }
    }

    if (mode.id === 'llm-mcp-semantic') {
      const client = await connectMcp(mode.id, mappingPath)
      const [listed, described, semantic] = await Promise.all([
        client.callTool({ name: 'list_tables', arguments: {} }),
        client.callTool({ name: 'describe_table', arguments: { schema, table: view } }),
        client.callTool({ name: 'get_semantic_mapping', arguments: {} }),
      ])
      if (listed.isError || described.isError || semantic.isError) throw new Error('MCP context request failed')
      context = { tables: listed.structuredContent.tables, view: described.structuredContent.table,
        businessMetrics: semantic.structuredContent.businessMetrics,
        businessConcepts: semantic.structuredContent.businessConcepts,
        currency: semantic.structuredContent.currency }
    }
    const sql = await generateSql(mode, context)
    const client = sessions.get(mode.id) || await connectMcp(mode.id, structuralMappingPath)
    const result = await client.callTool({ name: 'execute_read_only_query', arguments: { sql, pageSize: 10 } })
    if (result.isError || !result.structuredContent) throw new Error('MCP rejected or failed the generated query')
    return summarize(mode.id, sql, result.structuredContent.rows, performance.now() - started)
  } catch (error) {
    return { mode: mode.id, status: 'error', error: error.message, responseMs: +(performance.now() - started).toFixed(1) }
  }
}

async function generateSql(mode, context) {
  const semanticNote = mode.mappingForPrompt
    ? 'Use the supplied semantic metric definitions to answer the business question accurately.'
    : 'No business metric definitions are supplied. Use only the schema context; do not invent columns.'
  const prompt = [
    'Return one PostgreSQL SELECT statement only, with no Markdown or explanation.',
    'Use only the supplied view and columns. The execution layer enforces read-only access.',
    semanticNote,
    `Question: ${question}`,
    `Schema context: ${JSON.stringify(context)}`,
  ].join('\n')
  const response = (await requestGemini(prompt)).trim().replace(/^```(?:sql)?\s*/i, '').replace(/\s*```$/, '').trim()
  if (!/^select\b/i.test(response)) throw new Error('Model did not return a SELECT statement')
  return response
}

function summarize(mode, sql, rows, responseMs) {
  const field = rows[0] && (Object.keys(rows[0]).find((key) => /gross|sales|total/i.test(key)) ||
    (Object.keys(rows[0]).length === 1 ? Object.keys(rows[0])[0] : null))
  const actual = field ? Number(rows[0][field]) : NaN
  return { mode, status: 'ok', responseMs: +responseMs.toFixed(1), sql,
    resultCorrect: Number.isFinite(actual) && Math.abs(actual - expected) < 0.005,
    expectedGrossSalesCad: expected, actualGrossSalesCad: Number.isFinite(actual) ? actual : null }
}

const results = []
try {
  const context = await getSchemaDescription()
  for (const mode of modes) results.push(await runMode(mode, context))
  const report = { fixture: 'controlled-synthetic-smoke', question, model: 'gemini-3.5-flash-lite',
    modelSettings: { temperature: 'provider default', timeoutMs: 30000 },
    mappingVersion: mapping.version, expectedGrossSalesCad: expected, results }
  await writeFile(outputPath, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
  if (results.some((result) => result.status !== 'ok' || !result.resultCorrect)) process.exitCode = 1
} finally {
  await Promise.allSettled([...sessions.values()].map((client) => client.close()))
  await rm(temp, { recursive: true, force: true })
}
