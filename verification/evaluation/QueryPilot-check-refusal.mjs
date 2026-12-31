import { readFile } from 'node:fs/promises'
import { generateRetailResponsePlan } from './backend/src/services/assistant/query-planner.js'
import { loadMapping } from './mcp-server/src/mapping.js'

const suite = JSON.parse(await readFile('database/evaluation/ac02-retail-questions-v1.json', 'utf8'))
const cases = [
  ['online-25', 'online-retail-v1.2.1-rule-candidate.json'],
  ['synthetic-25', 'synthetic-retail-v1.json'],
]

for (const [id, filename] of cases) {
  const test = suite.cases.find((entry) => entry.id === id)
  const mapping = await loadMapping('database/mappings/' + filename)
  if (!test || test.datasetId !== mapping.datasetId) throw new Error('Evaluation case mismatch: ' + id)

  try {
    const plan = await generateRetailResponsePlan({
      question: test.question,
      businessMetrics: mapping.businessMetrics,
    }, mapping)

    console.log(JSON.stringify(plan.kind === 'query'
      ? { id, kind: plan.kind, outcome: 'Query proposed. No execution attempted.' }
      : { id, kind: plan.kind, message: plan.message }))
  } catch (error) {
    console.log(JSON.stringify({ id, kind: 'error', message: error.message }))
    process.exitCode = 1
  }
}
