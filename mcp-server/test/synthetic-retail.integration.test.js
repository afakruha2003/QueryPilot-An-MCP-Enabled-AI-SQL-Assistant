import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

const root = new URL('..', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\')
const mappingPath = new URL('../../database/mappings/synthetic-retail-v1.json', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\')
const databaseUrl = process.env.MCP_TEST_SYNTHETIC_DATABASE_URL

test('synthetic alternate-schema MCP tool contract and exact references', {
  skip: !databaseUrl && 'Set MCP_TEST_SYNTHETIC_DATABASE_URL to the restricted local synthetic database login.',
}, async () => {
  const client = new Client({ name: 'querypilot-synthetic-integration-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: databaseUrl,
      MCP_MAPPING_PATH: mappingPath,
      MCP_QUERY_TIMEOUT_MS: '3000',
      MCP_MAX_PAGE_SIZE: '50',
      MCP_MAX_RESULT_ROWS: '100',
      RETAIL_ACTIVATION_FILE: '',
    },
    stderr: 'pipe',
  })
  await client.connect(transport)
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
  const query = async (sql) => {
    const result = await call('execute_read_only_query', { sql, pageSize: 50 })
    assert.notEqual(result.isError, true, result.content?.[0]?.text)
    assert.equal(result.structuredContent.datasetId, 'synthetic-retail-demo')
    assert.equal(result.structuredContent.mappingVersion, 'synthetic-retail-v1-dev')
    return result.structuredContent.rows
  }
  try {
    const listed = (await call('list_tables')).structuredContent
    assert.equal(listed.databaseName, 'querypilot_retail_synthetic')
    assert.deepEqual(listed.tables.map(({ schema, name, kind }) => [schema, name, kind]), [
      ['shop_demo', 'product_directory_v1', 'view'], ['shop_demo', 'sales_analytics_v1', 'view'],
    ])
    assert.equal(listed.tables.some(({ name }) => name === 'sales_order'), false)

    const described = (await call('describe_table', { schema: 'shop_demo', table: 'sales_analytics_v1' })).structuredContent
    assert.equal(described.table.columns.length, 12)
    assert.equal(described.table.columns.find(({ name }) => name === 'gross').dataType, 'numeric(14,2)')
    assert.equal((await call('describe_table', { schema: 'shop_demo', table: 'sales_order' })).isError, true)

    const relationships = (await call('get_relationships')).structuredContent
    assert.equal(relationships.datasetId, 'synthetic-retail-demo')
    assert.equal(relationships.relationships.length, 4)
    const mapping = (await call('get_semantic_mapping')).structuredContent
    assert.equal(mapping.currency.code, 'CAD')
    assert.equal(mapping.timestampSemantics.timeZone, 'UTC')
    assert.equal(mapping.businessMetrics.find(({ name }) => name === 'discount').status, 'unavailable')
    const returns = mapping.businessMetrics.find(({ name }) => name === 'returns')
    assert.equal(returns.nullAggregation, 'zero')
    assert.match(returns.nullSemantics, /absence of a credit is not unknown/i)

    const metrics = (await query(`SELECT count(sale_id)::text AS eligible_lines,
      sum(sale_units)::text AS units, sum(gross)::text AS gross,
      count(DISTINCT sale_id)::text AS orders, round(sum(gross)/count(DISTINCT sale_id),2)::text AS aov,
      sum(returns)::text AS returns, count(DISTINCT return_id)::text AS return_transactions,
      (sum(gross)-sum(returns))::text AS net_sales FROM shop_demo.sales_analytics_v1`))[0]
    assert.deepEqual(metrics, {
      eligible_lines: '11', units: '15', gross: '521.00', orders: '6', aov: '86.83',
      returns: '40.00', return_transactions: '1', net_sales: '481.00',
    })
    assert.deepEqual(await query(`SELECT date_trunc('month', date)::date::text AS month, sum(gross)::text AS gross
      FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL GROUP BY 1 ORDER BY 1`), [
      { month: '2026-01-01', gross: '293.00' }, { month: '2026-02-01', gross: '228.00' },
    ])
    assert.deepEqual(await query(`SELECT country, sum(gross)::text AS gross FROM shop_demo.sales_analytics_v1
      WHERE sale_id IS NOT NULL GROUP BY country ORDER BY country`), [
      { country: 'Canada', gross: '476.00' }, { country: 'United States', gross: '45.00' },
    ])
    assert.deepEqual(await query(`SELECT product_identifier, sum(merchandise_units)::text AS units
      FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible
      GROUP BY product_identifier ORDER BY sum(merchandise_units) DESC,product_identifier`), [
      { product_identifier: 'SKU-MUG', units: '7' },
      { product_identifier: 'SKU-LAMP', units: '4' },
      { product_identifier: 'SKU-CHAIR', units: '2' },
    ])
    assert.deepEqual(await query(`SELECT product_identifier, sum(gross)::text AS gross
      FROM shop_demo.sales_analytics_v1 WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible
      GROUP BY product_identifier ORDER BY sum(gross) DESC,product_identifier`), [
      { product_identifier: 'SKU-CHAIR', gross: '240.00' },
      { product_identifier: 'SKU-LAMP', gross: '160.00' },
      { product_identifier: 'SKU-MUG', gross: '105.00' },
    ])
    assert.deepEqual(await query(`SELECT count(*)::text AS row_count FROM shop_demo.sales_analytics_v1
      WHERE country='Canada' AND date >= DATE '2026-02-01' AND product_identifier='SKU-CHAIR' AND sale_id IS NOT NULL`), [
      { row_count: '1' },
    ])
    assert.deepEqual(await query(`SELECT count(*)::text AS rows, coalesce(sum(gross),0)::text AS gross
      FROM shop_demo.sales_analytics_v1 WHERE false`), [{ rows: '0', gross: '0' }])
    assert.equal((await call('execute_read_only_query', { sql: 'DELETE FROM shop_demo.sales_analytics_v1' })).isError, true)
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})
