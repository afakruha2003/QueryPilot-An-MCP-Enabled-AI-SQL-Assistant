import { resolve } from 'node:path'
import { loadMapping } from './mcp-server/src/mapping.js'
import { generateRetailResponsePlan } from './backend/src/services/assistant/query-planner.js'

const mapping = await loadMapping(resolve('database/mappings/online-retail-v1.2.1-rule-candidate.json'))
const question = 'What were net sales last month?'
const plan = await generateRetailResponsePlan({ question, businessMetrics: mapping.businessMetrics }, mapping)
console.log(JSON.stringify(plan.kind === 'query'
  ? { kind: plan.kind, sql: plan.sql }
  : { kind: plan.kind, message: plan.message }))
