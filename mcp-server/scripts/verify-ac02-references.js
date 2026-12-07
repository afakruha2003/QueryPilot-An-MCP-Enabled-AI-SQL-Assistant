import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { loadMapping } from '../src/mapping.js'
import { validateReadOnlySql } from '../src/sql-policy.js'

const serverDirectory = resolve(fileURLToPath(new URL('..', import.meta.url)))
const repositoryDirectory = resolve(serverDirectory, '..')
const require = createRequire(resolve(serverDirectory, 'package.json'))
const { Client } = require('pg')
const fixture = JSON.parse(await readFile(resolve(repositoryDirectory, 'database/evaluation/ac02-retail-questions-v1.json'), 'utf8'))
if (fixture.cases.length !== 50 || new Set(fixture.cases.map(({ id }) => id)).size !== 50) {
  throw new Error('AC-02 fixture must contain exactly 50 uniquely identified question cases.')
}

const datasets = [
  { id: 'online-retail-demo', mapping: '../database/mappings/online-retail-v1.2.1-rule-candidate.json', mappingPath: resolve(repositoryDirectory, 'database/mappings/online-retail-v1.2.1-rule-candidate.json'), url: process.env.MCP_TEST_DATABASE_URL },
  { id: 'synthetic-retail-demo', mapping: '../database/mappings/synthetic-retail-v1.json', mappingPath: resolve(repositoryDirectory, 'database/mappings/synthetic-retail-v1.json'), url: process.env.MCP_TEST_SYNTHETIC_DATABASE_URL },
]
let verified = 0
for (const dataset of datasets) {
  if (!dataset.url) throw new Error(`Missing restricted test database URL for ${dataset.id}.`)
  const cases = fixture.cases.filter((entry) => entry.datasetId === dataset.id && entry.kind === 'reference-query')
  const mapping = await loadMapping(dataset.mappingPath)
  const client = new Client({ connectionString: dataset.url, application_name: 'querypilot-ac02-reference-verification' })
  try {
    await client.connect()
    await client.query('BEGIN READ ONLY')
    for (const item of cases) {
      const started = performance.now()
      const validated = validateReadOnlySql(item.sql, mapping)
      const response = await client.query(validated.sql)
      if (JSON.stringify(response.rows) !== JSON.stringify(item.expectedRows)) {
        throw new Error(`Reference query ${item.id} expected ${JSON.stringify(item.expectedRows)} but returned ${JSON.stringify(response.rows)}.`)
      }
      verified += 1
    }
    await client.query('ROLLBACK')
    console.log(`${dataset.id}: ${cases.length} AC-02 read-only SQL references verified with the MCP SQL validator.`)
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    await client.end().catch(() => {})
  }
}
console.log(`Verified ${verified} independently specified answerable references across ${fixture.cases.length} AC-02 cases. AI scoring is not performed by this script.`)
