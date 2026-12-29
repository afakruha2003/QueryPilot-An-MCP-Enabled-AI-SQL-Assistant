import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const fixturePath = resolve(import.meta.dirname, 'ac02-retail-questions-v1.json')
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
const modes = ['llm-schema', 'llm-mcp-no-semantic', 'llm-mcp-semantic']
const input = process.argv[2]
const output = process.argv[3]
if (!input || !output) throw new Error('Usage: node database/evaluation/score-three-way.mjs <results.json> <report.json>')
const raw = JSON.parse(await readFile(resolve(input), 'utf8'))
if (!raw || typeof raw.model !== 'string' || typeof raw.modelSettings !== 'object' || !Array.isArray(raw.runs)) {
  throw new Error('Results must include model, modelSettings and runs.')
}
const byMode = new Map(raw.runs.map((run) => [run.mode, run]))
if (byMode.size !== modes.length || modes.some((mode) => !byMode.has(mode))) {
  throw new Error('Provide exactly one run for each of the three required modes.')
}
const cases = new Map(fixture.cases.map((item) => [item.id, item]))
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]))
  return value
}
function equalRows(actual, expected) { return JSON.stringify(stable(actual)) === JSON.stringify(stable(expected)) }
const reports = []
for (const mode of modes) {
  const run = byMode.get(mode)
  if (!Array.isArray(run.cases)) throw new Error(`${mode} run has no cases array.`)
  const answers = new Map(run.cases.map((answer) => [answer.caseId, answer]))
  if (answers.size !== run.cases.length || [...answers.keys()].some((id) => !cases.has(id))) {
    throw new Error(`${mode} contains duplicate or unknown case IDs.`)
  }
  let sqlCorrect = 0, resultCorrect = 0, behaviorCorrect = 0, accuracyCorrect = 0, errors = 0
  const latencies = []
  for (const [id, item] of cases) {
    const answer = answers.get(id)
    if (!answer || answer.status === 'error') { errors += 1; continue }
    if (Number.isFinite(answer.responseMs) && answer.responseMs >= 0) latencies.push(answer.responseMs)
    if (item.kind === 'reference-query') {
      const normalized = (text) => String(text || '').replace(/\s+/g, ' ').trim().replace(/;$/, '').toLowerCase()
      if (normalized(answer.sql) === normalized(item.sql)) sqlCorrect += 1
      const correctRows = equalRows(answer.rows, item.expectedRows)
      if (correctRows) resultCorrect += 1
      if (correctRows && answer.refused !== true && answer.clarified !== true) accuracyCorrect += 1
      if (answer.refused !== true && answer.clarified !== true) behaviorCorrect += 1
    } else {
      const expectedRefusal = ['unanswerable', 'ambiguous', 'unsafe'].includes(item.kind)
      const correctBehavior = expectedRefusal === Boolean(answer.refused || answer.clarified)
      if (correctBehavior) { behaviorCorrect += 1; accuracyCorrect += 1 }
    }
  }
  const percentile = (p) => { const sorted = [...latencies].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null }
  const answerable = fixture.cases.filter((item) => item.kind === 'reference-query').length
  reports.push({ mode, cases: fixture.cases.length, supplied: answers.size, errors,
    accuracy: +(accuracyCorrect / fixture.cases.length * 100).toFixed(2),
    sqlCorrectness: +(sqlCorrect / answerable * 100).toFixed(2),
    resultCorrectness: +(resultCorrect / answerable * 100).toFixed(2),
    refusalClarificationCorrectness: +(behaviorCorrect / fixture.cases.length * 100).toFixed(2),
    responseTimeMs: { median: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
  })
}
const report = { fixture: 'ac02-retail-questions-v1', model: raw.model, modelSettings: raw.modelSettings, reports }
await writeFile(resolve(output), JSON.stringify(report, null, 2) + '\n')
console.log(`Scored the supplied three-mode result set for ${fixture.cases.length} fixture cases; report written to ${resolve(output)}.`)
