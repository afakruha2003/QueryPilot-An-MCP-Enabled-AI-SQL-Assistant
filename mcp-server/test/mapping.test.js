import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMapping, validateMapping } from '../src/mapping.js'
import { createDashboardAdapter } from '../src/dashboard-adapter.js'
import { createDatabase } from '../src/database.js'

const mappingPath = resolve(fileURLToPath(new URL('../../database/mappings/online-retail-v1.json', import.meta.url)))
const candidateMappingPath = resolve(fileURLToPath(new URL('../../database/mappings/online-retail-v1.1.0-rule-candidate.json', import.meta.url)))
const syntheticMappingPath = resolve(fileURLToPath(new URL('../../database/mappings/synthetic-retail-v1.json', import.meta.url)))

test('loads the retail mapping as a fail-closed draft with pending metrics', async () => {
  const mapping = await loadMapping(mappingPath)
  assert.equal(mapping.approvalStatus, 'draft')
  assert.equal(mapping.queryableObjectsStatus, 'approved')
  assert.equal(mapping.approvedObjects.length, 1)
  assert.equal(mapping.businessMetrics.every((metric) => metric.status === 'pending-business-approval' && metric.definition === null), true)
})

test('rejects malformed object, column, relationship, and metric definitions', () => {
  const base = {
    datasetId: 'fixture', version: '1', approvalStatus: 'approved', defaultSchema: 'reviewed_projection',
    approvedObjects: [{ schema: 'reviewed_projection', name: 'browse_v1', columns: ['invoice_code'] }],
    entities: [], relationships: [], businessMetrics: [],
  }
  assert.throws(() => validateMapping({ ...base, approvedObjects: [{ ...base.approvedObjects[0], name: 'not-valid!' }] }))
  assert.throws(() => validateMapping({ ...base, approvedObjects: [{ ...base.approvedObjects[0], columns: ['bad-name'] }] }))
  assert.throws(() => validateMapping({ ...base, relationships: [{ from: 'a' }] }))
  assert.throws(() => validateMapping({ ...base, businessMetrics: [{ name: 'gross_sales', status: 'approved', definition: null }] }))
})

test('validates the development-approved candidate while retaining formal draft status', async () => {
  const mapping = await loadMapping(candidateMappingPath)
  assert.equal(mapping.version, '1.1.0-rule-candidate')
  assert.equal(mapping.approvalStatus, 'development-approved')
  assert.deepEqual(mapping.decisionState, { developmentRules: 'approved', formalStakeholderApproval: 'pending' })
  assert.equal(mapping.currency.code, 'GBP')
  assert.equal(mapping.timestampSemantics.timeZone, 'unspecified')
  assert.deepEqual(mapping.supportedFilters.map(({ name }) => name), ['date', 'country', 'product'])
  assert.deepEqual(mapping.productRankings.map(({ name, metric }) => [name, metric]), [
    ['gross_sales', 'gross_sales'],
    ['paid_quantity', 'paid_sales_units'],
  ])
  assert.equal(mapping.businessMetrics.find(({ name }) => name === 'returns').status, 'unavailable')
  assert.equal(mapping.businessMetrics.find(({ name }) => name === 'net_sales').status, 'unavailable')
  assert.equal(mapping.businessMetrics.find(({ name }) => name === 'return_transactions').status, 'unavailable')
  assert.equal(mapping.businessMetrics.find(({ name }) => name === 'gross_sales').status, 'development-approved')
})

test('rejects invalid business concept, currency, timestamp and filter metadata', async () => {
  const mapping = await loadMapping(candidateMappingPath)
  assert.throws(() => validateMapping({ ...mapping, businessConcepts: [{ ...mapping.businessConcepts[0], requirement: 'invented' }] }))
  assert.throws(() => validateMapping({ ...mapping, currency: { ...mapping.currency, code: 'GBP£' } }))
  assert.throws(() => validateMapping({ ...mapping, timestampSemantics: { ...mapping.timestampSemantics, timezoneConversionApplied: 'false' } }))
  assert.throws(() => validateMapping({ ...mapping, supportedFilters: [{ ...mapping.supportedFilters[0], status: 'available-ish' }] }))
  assert.throws(() => validateMapping({ ...mapping, productRankings: [{ ...mapping.productRankings[0], groupBy: 'retail_data.products.description' }] }))
})

test('validates product ranking fields against declared entities for any retail schema', async () => {
  const mapping = await loadMapping(candidateMappingPath)
  const alternate = {
    ...mapping,
    entities: [{ name: 'product', source: 'shop_demo.product_catalog', grain: 'one row per product', fields: ['product_id', 'sku_code'], identifierField: 'sku_code' }],
    productRankings: mapping.productRankings.map((ranking) => ({ ...ranking, groupBy: 'shop_demo.product_catalog.sku_code' })),
  }
  assert.equal(validateMapping(alternate), alternate)
  assert.throws(() => validateMapping({
    ...alternate,
    productRankings: alternate.productRankings.map((ranking) => ({ ...ranking, groupBy: 'shop_demo.product_catalog.missing' })),
  }), /productRankings are invalid/)
})

test('generates the Dashboard view and config from the development-approved mapping', async () => {
  const mapping = await loadMapping(candidateMappingPath)
  const adapter = createDashboardAdapter(mapping)
  assert.match(adapter.sql, /l\."quantity" > 0 AND l\."unit_price" > 0 AND i\."invoice_no" NOT ILIKE 'C%'/)
  assert.match(adapter.sql, /i\."invoice_date"::date AS "date"/)
  assert.equal(adapter.config.version, mapping.version)
  assert.equal(adapter.config.currency, mapping.currency.code)
  assert.equal(adapter.config.productRanking, 'gross')
  assert.equal(Object.hasOwn(adapter.config.columns, 'returns'), false)
})

test('generates Backend analytics config from an approved existing view and semantic null policy', async () => {
  const mapping = await loadMapping(syntheticMappingPath)
  const adapter = createDashboardAdapter(mapping)
  assert.equal(adapter.sql, null)
  assert.equal(adapter.config.datasetId, mapping.datasetId)
  assert.equal(adapter.config.version, mapping.version)
  assert.equal(adapter.config.view, 'sales_analytics_v1')
  assert.deepEqual(adapter.config.nullPolicies, { returns: 'zero' })
  assert.deepEqual(adapter.config.productLabels, {
    schema: 'shop_demo', view: 'product_directory_v1',
    columns: { productIdentifier: 'product_identifier', displayLabel: 'display_label' },
  })
})

test('development-approved mappings reject non-loopback PostgreSQL targets', async () => {
  const mapping = await loadMapping(candidateMappingPath)
  assert.throws(() => createDatabase({
    connectionString: 'postgresql://user:pass@db.example.invalid:5432/retail',
    queryTimeoutMs: 1000,
    mapping,
  }), /loopback PostgreSQL host/)
  const local = createDatabase({
    connectionString: 'postgresql://user:pass@127.0.0.1:5433/retail',
    queryTimeoutMs: 1000,
    mapping,
  })
  await local.pool.end()
})
