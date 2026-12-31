import { resolve } from 'node:path'
import { connectDatabaseMcp } from './mcp-server/src/client.js'
import { loadMapping } from './mcp-server/src/mapping.js'
import { validateReadOnlySql } from './mcp-server/src/sql-policy.js'
import { generateRetailResponsePlan } from './backend/src/services/assistant/query-planner.js'
import { prepareAssistantQuestion, executeAssistantQuery } from './backend/src/services/assistant/assistant.js'

const firstQuestion = 'What is eligible gross sales?'
const followUp = 'Break those paid sales down by month.'
const mappingPath = resolve('database/mappings/synthetic-retail-v1.json')
const mapping = await loadMapping(mappingPath)
const url = new URL(process.env.MCP_DATABASE_URL)
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
  throw new Error('Expected a local PostgreSQL server.')
}
url.pathname = '/querypilot_retail_synthetic'

const { client } = await connectDatabaseMcp({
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
try {
  let previousQuestion
  for (const question of [firstQuestion, followUp]) {
    const prepared = await prepareAssistantQuestion(question, client)
    if (prepared.datasetId !== 'synthetic-retail-demo') throw new Error('Unexpected dataset.')
    const plan = await generateRetailResponsePlan({ ...prepared, previousQuestion }, mapping)
    if (plan.kind !== 'query') {
      console.log(JSON.stringify({ question, kind: plan.kind, message: plan.message }))
      break
    }
    try {
      validateReadOnlySql(plan.sql, mapping)
    } catch (error) {
      console.log(JSON.stringify({ question, code: 'QUERY_REJECTED', reason: error.message }))
      break
    }
    const { rows } = await executeAssistantQuery(prepared, plan.sql, client)
    console.log(JSON.stringify({ question, rows }))
    previousQuestion = question
  }
} finally {
  await client.close()
}


