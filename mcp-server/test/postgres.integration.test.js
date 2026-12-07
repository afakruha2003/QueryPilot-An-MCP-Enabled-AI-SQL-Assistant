import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const mappingPath = resolve(root, 'test/fixtures/online-retail-approved-test.json')
const candidateMappingPath = resolve(root, '../database/mappings/online-retail-v1.1.0-rule-candidate.json')
const databaseUrl = process.env.MCP_TEST_DATABASE_URL

test('live loopback PostgreSQL activates development rules without claiming formal stakeholder approval', {
  skip: !databaseUrl && 'Set MCP_TEST_DATABASE_URL to the dedicated local test DB to run development-mapping checks.',
}, async () => {
  const client = new Client({ name: 'querypilot-draft-approval-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: databaseUrl,
      MCP_MAPPING_PATH: candidateMappingPath,
      RETAIL_ACTIVATION_FILE: '',
      MCP_MAX_PAGE_SIZE: '50',
      MCP_MAX_RESULT_ROWS: '100',
      MCP_QUERY_TIMEOUT_MS: '3000',
    },
    stderr: 'pipe',
  })
  await client.connect(transport)
  const read = async (sql) => {
    const result = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql },
    })
    assert.notEqual(result.isError, true, result.content?.[0]?.text)
    assert.equal(result.structuredContent.mappingVersion, '1.1.0-rule-candidate')
    return result.structuredContent.rows[0]
  }
  try {
    const semantic = await client.callTool({ name: 'get_semantic_mapping', arguments: {} })
    assert.equal(semantic.structuredContent.mappingVersion, '1.1.0-rule-candidate')
    assert.equal(semantic.structuredContent.approvalStatus, 'development-approved')
    assert.equal(semantic.structuredContent.decisionState.formalStakeholderApproval, 'pending')
    assert.equal(semantic.structuredContent.businessMetrics.find(({ name }) => name === 'returns').status, 'unavailable')
    const query = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT count(*) FROM retail_data.mcp_invoice_lines_v1' },
    })
    assert.notEqual(query.isError, true)
    assert.equal(query.structuredContent.mappingVersion, '1.1.0-rule-candidate')
    // Keep exact full-dataset checks while staying within the per-query timeout under test concurrency.
    const eligibleRows = await read(`SELECT count(*)::text AS eligible_rows
      FROM retail_data.analytics_v1_1_0_dev WHERE sale_id IS NOT NULL`)
    const salesSums = await read(`SELECT sum(sale_units)::text AS units_sold,
      sum(gross)::text AS gross_sales FROM retail_data.analytics_v1_1_0_dev`)
    const totalOrders = await read(`SELECT count(DISTINCT sale_id)::text AS total_orders
      FROM retail_data.analytics_v1_1_0_dev WHERE sale_id IS NOT NULL`)
    assert.equal(eligibleRows.eligible_rows, '530104')
    assert.deepEqual(salesSums, { units_sold: '5588376', gross_sales: '10666684.5440' })
    assert.equal(totalOrders.total_orders, '20002')
    const quantityRanking = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: `SELECT product, sum(sale_units)::text AS paid_units
        FROM retail_data.analytics_v1_1_0_dev
        WHERE sale_id IS NOT NULL GROUP BY product
        ORDER BY sum(sale_units) DESC, product LIMIT 5` },
    })
    assert.notEqual(quantityRanking.isError, true)
    assert.deepEqual(quantityRanking.structuredContent.rows.map(({ product, paid_units }) => [product, paid_units]), [
      ['23843', '80995'], ['23166', '78033'], ['22197', '56921'], ['84077', '55047'], ['85099B', '48474'],
    ])
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})

test('PostgreSQL-backed MCP tools inspect schema, page rows, and enforce SQL rejection', {
  skip: !databaseUrl && 'Set MCP_TEST_DATABASE_URL to the dedicated local test DB to run PostgreSQL integration checks.',
}, async () => {
  const client = new Client({ name: 'querypilot-postgres-integration-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: databaseUrl,
      MCP_MAPPING_PATH: mappingPath,
      MCP_MAX_PAGE_SIZE: '50',
      MCP_MAX_RESULT_ROWS: '100',
      MCP_QUERY_TIMEOUT_MS: '3000',
    },
    stderr: 'pipe',
  })
  await client.connect(transport)
  try {
    const discovered = await client.callTool({ name: 'list_tables', arguments: {} })
    assert.equal(discovered.structuredContent.databaseName, 'querypilot_retail')
    assert.equal(discovered.structuredContent.tables.some((table) => table.name === 'mcp_invoice_lines_v1'), true)

    const described = await client.callTool({
      name: 'describe_table',
      arguments: { schema: 'retail_data', table: 'mcp_invoice_lines_v1' },
    })
    assert.equal(described.structuredContent.table.columns.length, 8)
    assert.equal(described.structuredContent.table.columns.some((column) => column.name === 'customer_id'), false)

    const relationships = await client.callTool({ name: 'get_relationships', arguments: {} })
    assert.equal(relationships.structuredContent.datasetId, 'online-retail-mcp-integration-test')
    assert.equal(relationships.structuredContent.mappingVersion, 'test-1')
    assert.deepEqual(relationships.structuredContent.relationships, [])

    const count = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT count(*) AS row_count FROM retail_data.mcp_invoice_lines_v1' },
    })
    assert.equal(count.structuredContent.rows[0].row_count, '541909')

    const firstPage = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT line_id FROM retail_data.mcp_invoice_lines_v1 ORDER BY line_id', pageSize: 10, offset: 0 },
    })
    const secondPage = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT line_id FROM retail_data.mcp_invoice_lines_v1 ORDER BY line_id', pageSize: 10, offset: 10 },
    })
    assert.equal(firstPage.structuredContent.rows.length, 10)
    assert.equal(firstPage.structuredContent.hasMore, true)
    assert.equal(secondPage.structuredContent.rows.length, 10)
    assert.notEqual(firstPage.structuredContent.rows[0].line_id, secondPage.structuredContent.rows[0].line_id)

    const cap = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT line_id FROM retail_data.mcp_invoice_lines_v1 ORDER BY line_id', pageSize: 50, offset: 100 },
    })
    assert.equal(cap.structuredContent.rows.length, 0)
    assert.equal(cap.structuredContent.truncated, true)

    const rejected = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'DELETE FROM retail_data.mcp_invoice_lines_v1' },
    })
    assert.equal(rejected.isError, true)
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})

test('runtime profile activation validates candidates, preserves failures, and rolls back against PostgreSQL', {
  skip: !databaseUrl && 'Set MCP_TEST_DATABASE_URL to the dedicated local test DB to run profile lifecycle integration checks.',
}, async () => {
  const work = await mkdtemp(join(tmpdir(), 'querypilot-mcp-lifecycle-'))
  const activationPath = join(work, 'activation.json')
  const profilePath = join(work, 'candidate.json')
  const candidateMappingPath = join(work, 'candidate-mapping.json')
  const invalidProfilePath = join(work, 'invalid-candidate.json')
  const invalidMappingPath = join(work, 'invalid-mapping.json')
  const mapping = JSON.parse(await readFile(mappingPath, 'utf8'))
  const candidateMapping = { ...mapping, version: 'lifecycle-test-v2' }
  const invalidMapping = {
    ...candidateMapping,
    version: 'lifecycle-invalid-v3',
    approvedObjects: candidateMapping.approvedObjects.map((object) => ({ ...object, name: 'missing_view_for_test' })),
  }
  await writeFile(candidateMappingPath, JSON.stringify(candidateMapping))
  await writeFile(invalidMappingPath, JSON.stringify(invalidMapping))
  await writeFile(profilePath, JSON.stringify({
    datasetId: candidateMapping.datasetId,
    version: candidateMapping.version,
    mcpMappingPath: candidateMappingPath,
    mcpDatabaseUrlEnv: 'MCP_DATABASE_URL',
  }))
  await writeFile(invalidProfilePath, JSON.stringify({
    datasetId: invalidMapping.datasetId,
    version: invalidMapping.version,
    mcpMappingPath: invalidMappingPath,
    mcpDatabaseUrlEnv: 'MCP_DATABASE_URL',
  }))

  const client = new Client({ name: 'querypilot-mapping-lifecycle-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: databaseUrl,
      MCP_MAPPING_PATH: mappingPath,
      MCP_QUERY_TIMEOUT_MS: '3000',
      RETAIL_ACTIVATION_FILE: activationPath,
    },
    stderr: 'pipe',
  })
  const publish = async (command) => {
    const pending = activationPath + '.pending'
    await writeFile(pending, JSON.stringify(command))
    await rename(pending, activationPath)
  }
  const waitForVersion = async (version) => {
    const deadline = Date.now() + 9000
    while (Date.now() < deadline) {
      const result = await client.callTool({ name: 'get_semantic_mapping', arguments: {} })
      if (result.structuredContent.mappingVersion === version) return result.structuredContent
      await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    }
    throw new Error(`MCP profile version ${version} was not observed before timeout.`)
  }

  try {
    await client.connect(transport)
    assert.equal((await client.callTool({ name: 'get_semantic_mapping', arguments: {} })).structuredContent.mappingVersion, 'test-1')
    await publish({ requestId: 'activate-v2', action: 'activate', profile: 'candidate.json' })
    assert.equal((await waitForVersion('lifecycle-test-v2')).datasetId, candidateMapping.datasetId)

    await publish({ requestId: 'reject-v3', action: 'activate', profile: 'invalid-candidate.json' })
    await new Promise((resolveWait) => setTimeout(resolveWait, 3400))
    assert.equal((await client.callTool({ name: 'get_semantic_mapping', arguments: {} })).structuredContent.mappingVersion, 'lifecycle-test-v2')

    await publish({ requestId: 'rollback-v2', action: 'rollback' })
    assert.equal((await waitForVersion('test-1')).datasetId, mapping.datasetId)
  } finally {
    await client.close().catch(() => {})
    await transport.close().catch(() => {})
    await rm(work, { recursive: true, force: true })
  }
})
