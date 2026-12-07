import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

const root = new URL('..', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\')
const mappingPath = new URL('../../database/mappings/online-retail-v1.2.1-rule-candidate.json', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\')
const databaseUrl = process.env.MCP_TEST_DATABASE_URL

test('v1.2 local MCP metrics, labels, filters, rankings, and read-only boundary', {
  skip: !databaseUrl && 'Set MCP_TEST_DATABASE_URL to a loopback database with the v1.2 views to run live checks.',
}, async () => {
  const client = new Client({ name: 'querypilot-phase4-2-integration-test', version: '0.1.0' })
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
  const query = async (sql) => {
    const result = await client.callTool({ name: 'execute_read_only_query', arguments: { sql, pageSize: 50 } })
    assert.notEqual(result.isError, true, result.content?.[0]?.text)
    assert.equal(result.structuredContent.mappingVersion, '1.2.1-rule-candidate')
    return result.structuredContent.rows
  }
  try {
    const mapping = (await client.callTool({ name: 'get_semantic_mapping', arguments: {} })).structuredContent
    assert.equal(mapping.mappingVersion, '1.2.1-rule-candidate')
    assert.equal(mapping.approvalStatus, 'development-approved')
    assert.equal(mapping.decisionState.formalStakeholderApproval, 'pending')
    assert.deepEqual(mapping.productClassifications.nonMerchandiseStockCodes, ['DOT', 'POST', 'M', 'B'])
    assert.equal(mapping.productLabelMapping.entries, 4070)
    assert.equal(mapping.productLabelMapping.reviewedEntries, 7)

    const relationships = (await client.callTool({ name: 'get_relationships', arguments: {} })).structuredContent
    assert.equal(relationships.datasetId, 'online-retail-demo')
    assert.equal(relationships.mappingVersion, '1.2.1-rule-candidate')
    assert.equal(relationships.relationships.some(({ from, to }) =>
      from === 'retail_data.invoice_lines.invoice_id' && to === 'retail_data.invoices.invoice_id'), true)

    // Keep exact full-dataset checks while staying within the per-query timeout under test concurrency.
    const source = (await query(`SELECT count(*)::text AS source_rows
      FROM retail_data.analytics_v1_2_1_dev`))[0]
    const sales = (await query(`SELECT count(*)::text AS eligible_rows,
      sum(sale_units)::text AS paid_units,sum(gross)::text AS gross_sales
      FROM retail_data.analytics_v1_2_1_dev WHERE sale_id IS NOT NULL`))[0]
    const returns = (await query(`SELECT sum(returns)::text AS returns
      FROM retail_data.analytics_v1_2_1_dev`))[0]
    const orders = (await query(`SELECT count(DISTINCT sale_id)::text AS total_orders
      FROM retail_data.analytics_v1_2_1_dev WHERE sale_id IS NOT NULL`))[0]
    const returnTransactions = (await query(`SELECT count(DISTINCT return_id)::text AS return_transactions
      FROM retail_data.analytics_v1_2_1_dev WHERE return_id IS NOT NULL`))[0]
    assert.equal(source.source_rows, '541909')
    assert.deepEqual(sales, {
      eligible_rows: '530104', paid_units: '5588376', gross_sales: '10666684.5440',
    })
    assert.equal(returns.returns, '896812.4900')
    assert.equal((Number(sales.gross_sales) - Number(returns.returns)).toFixed(4), '9769872.0540')
    assert.equal(orders.total_orders, '20002')
    assert.equal(returnTransactions.return_transactions, '3837')

    const ranking = await query(`SELECT a.product_identifier, l.display_label,
      a.gross AS gross
      FROM (SELECT product_identifier,sum(gross)::numeric(20,2)::text AS gross
        FROM retail_data.analytics_v1_2_1_dev
        WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible
        GROUP BY product_identifier ORDER BY sum(gross) DESC,product_identifier LIMIT 10) a
      JOIN retail_data.product_labels_v1_2_1_dev l USING (product_identifier)
      ORDER BY a.gross::numeric DESC,a.product_identifier`)
    assert.deepEqual(ranking.map(({ product_identifier, gross }) => [product_identifier, gross]), [
      ['22423', '174484.74'], ['23843', '168469.60'], ['85123A', '104518.80'],
      ['47566', '99504.33'], ['85099B', '94340.05'], ['23166', '81700.92'],
      ['23084', '66964.99'], ['22086', '64952.29'], ['84879', '59094.93'], ['79321', '54117.76'],
    ])
    assert.match(ranking[0].display_label, /^REGENCY CAKESTAND 3 TIER \(22423\)$/)

    const quantity = await query(`SELECT product_identifier, sum(merchandise_units)::text AS units
      FROM retail_data.analytics_v1_2_1_dev
      WHERE sale_id IS NOT NULL AND merchandise_ranking_eligible
      GROUP BY product_identifier ORDER BY sum(merchandise_units) DESC,product_identifier LIMIT 10`)
    assert.equal(quantity[0].product_identifier, '23843')
    assert.equal(quantity[0].units, '80995')
    assert.equal(quantity.some(({ product_identifier }) => ['DOT', 'POST', 'M', 'B'].includes(product_identifier)), false)
    assert.equal(quantity.some(({ product_identifier }) => product_identifier === '85099B'), true)

    const joinedIntegrity = (await query(`SELECT count(*)::text AS joined_rows,
      count(DISTINCT a.line_id)::text AS unique_lines
      FROM retail_data.analytics_v1_2_1_dev a
      JOIN retail_data.product_labels_v1_2_1_dev l USING (product_identifier)`))[0]
    assert.deepEqual(joinedIntegrity, { joined_rows: '541909', unique_lines: '541909' })

    const filtered = (await query(`SELECT count(*)::text AS rows, sum(gross)::text AS gross, sum(returns)::text AS returns
      FROM retail_data.analytics_v1_2_1_dev
      WHERE date >= DATE '2010-12-01' AND date <= DATE '2010-12-01'
        AND country = 'United Kingdom' AND product = '22423'`))[0]
    assert.ok(Number(filtered.rows) > 0)
    const empty = (await query(`SELECT count(*)::text AS rows,
      coalesce(sum(gross),0)::text AS gross,
      coalesce(sum(returns),0)::text AS returns,
      count(DISTINCT return_id)::text AS return_transactions
      FROM retail_data.analytics_v1_2_1_dev WHERE false`))[0]
    assert.deepEqual(empty, { rows: '0', gross: '0', returns: '0', return_transactions: '0' })

    const labels = (await query(`SELECT product_identifier,display_label,review_status
      FROM retail_data.product_labels_v1_2_1_dev
      WHERE product_identifier IN ('22423','23843','85123A','47566','85099B','23166','23084')
      ORDER BY product_identifier`))
    assert.equal(labels.length, 7)
    assert.equal(labels.every(({ review_status }) => review_status === 'reviewed'), true)

    const rejected = await client.callTool({ name: 'execute_read_only_query', arguments: {
      sql: 'DELETE FROM retail_data.analytics_v1_2_1_dev',
    } })
    assert.equal(rejected.isError, true)
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})
