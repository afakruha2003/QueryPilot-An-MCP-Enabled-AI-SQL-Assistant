import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)), '..')
const datasets = [
  { id: 'online-retail-demo', url: process.env.MCP_TEST_DATABASE_URL, mapping: '../database/mappings/online-retail-v1.2.1-rule-candidate.json' },
  { id: 'synthetic-retail-demo', url: process.env.MCP_TEST_SYNTHETIC_DATABASE_URL, mapping: '../database/mappings/synthetic-retail-v1.json' },
]
const repetitions = 20
const concurrency = 5

const scenarios = [
  ['discovery', () => ({ name: 'list_tables', arguments: {} })],
  ['semantic_mapping', () => ({ name: 'get_semantic_mapping', arguments: {} })],
  ['filtered_sales', (dataset) => ({ name: 'execute_read_only_query', arguments: { sql:
    dataset.id === 'online-retail-demo'
      ? "SELECT count(*)::text AS rows,sum(gross)::text AS gross FROM retail_data.analytics_v1_2_1_dev WHERE sale_id IS NOT NULL AND date >= DATE '2011-01-01' AND country = 'France'"
      : "SELECT count(sale_id)::text AS rows,sum(gross)::text AS gross FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL AND date >= DATE '2026-01-01' AND country = 'Canada'",
  } })],
  ['monthly_sales', (dataset) => ({ name: 'execute_read_only_query', arguments: { sql:
    dataset.id === 'online-retail-demo'
      ? "SELECT date_trunc('month',date)::date::text AS month,sum(gross)::text AS gross FROM retail_data.analytics_v1_2_1_dev WHERE sale_id IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 12"
      : "SELECT date_trunc('month',date)::date::text AS month,sum(gross)::text AS gross FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 12",
  } })],
  ['product_ranking', (dataset) => ({ name: 'execute_read_only_query', arguments: { sql:
    dataset.id === 'online-retail-demo'
      ? 'SELECT product_identifier,sum(gross)::text AS gross FROM retail_data.analytics_v1_2_1_dev WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible GROUP BY product_identifier ORDER BY sum(gross) DESC,product_identifier LIMIT 10'
      : 'SELECT product_identifier,sum(gross)::text AS gross FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible GROUP BY product_identifier ORDER BY sum(gross) DESC,product_identifier LIMIT 10',
  } })],
]

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
}

async function createSession(dataset) {
  const client = new Client({ name: 'querypilot-phase6-benchmark', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: resolve(root, 'mcp-server'),
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: dataset.url,
      MCP_MAPPING_PATH: dataset.mapping,
      MCP_QUERY_TIMEOUT_MS: '3000',
      MCP_MAX_PAGE_SIZE: '50',
      MCP_MAX_RESULT_ROWS: '1000',
      RETAIL_ACTIVATION_FILE: '',
    },
    stderr: 'pipe',
  })
  await client.connect(transport)
  return { client, transport }
}

for (const dataset of datasets) {
  if (!dataset.url) throw new Error(`Missing restricted test URL for ${dataset.id}.`)
  const baselineSession = await createSession(dataset)
  const baseline = []
  const baselineStarted = performance.now()
  try {
    for (const [name, makeRequest] of scenarios) {
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now()
        let failed = false
        try { failed = (await baselineSession.client.callTool(makeRequest(dataset))).isError === true } catch { failed = true }
        baseline.push({ name, ms: performance.now() - start, failed })
      }
    }
  } finally {
    await baselineSession.client.close()
    await baselineSession.transport.close().catch(() => {})
  }
  const baselineDurationMs = performance.now() - baselineStarted

  const sessions = await Promise.all(Array.from({ length: concurrency }, () => createSession(dataset)))
  const samples = []
  let concurrentDurationMs = 0
  try {
    const concurrentStarted = performance.now()
    await Promise.all(sessions.map(async (session, worker) => {
      for (let i = 0; i < repetitions; i += 1) {
        const [name, makeRequest] = scenarios[(i + worker) % scenarios.length]
        const start = performance.now()
        let failed = false
        try { failed = (await session.client.callTool(makeRequest(dataset))).isError === true } catch { failed = true }
        samples.push({ name, ms: performance.now() - start, failed })
      }
    }))
    concurrentDurationMs = performance.now() - concurrentStarted
  } finally {
    await Promise.all(sessions.map(async ({ client, transport }) => {
      await client.close()
      await transport.close().catch(() => {})
    }))
  }

  const summarize = (items) => Object.fromEntries(scenarios.map(([name]) => {
    const group = items.filter((sample) => sample.name === name)
    const latencies = group.map(({ ms }) => ms)
    return [name, {
      requests: group.length,
      errorsOrTimeouts: group.filter(({ failed }) => failed).length,
      medianMs: Number(percentile(latencies, 0.5).toFixed(1)),
      p95Ms: Number(percentile(latencies, 0.95).toFixed(1)),
      maxMs: Number(Math.max(...latencies).toFixed(1)),
    }]
  }))
  console.log(JSON.stringify({ datasetId: dataset.id, concurrency, cacheState: 'natural; not flushed', queryTimeoutMs: 3000,
    singleUserBaselineDurationMs: Number(baselineDurationMs.toFixed(1)), singleUserThroughputRps: Number((baseline.length * 1000 / baselineDurationMs).toFixed(2)),
    singleUserBaseline: summarize(baseline), concurrentDurationMs: Number(concurrentDurationMs.toFixed(1)),
    concurrentThroughputRps: Number((samples.length * 1000 / concurrentDurationMs).toFixed(2)),
    concurrent: summarize(samples), overallRequests: samples.length,
    overallErrorsOrTimeouts: samples.filter(({ failed }) => failed).length,
  }))
}
