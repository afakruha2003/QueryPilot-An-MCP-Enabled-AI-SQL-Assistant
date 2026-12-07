import test from 'node:test'
import assert from 'node:assert/strict'
import { loadMapping, validateMapping } from '../src/mapping.js'
import { createDashboardAdapter } from '../src/dashboard-adapter.js'

const mappingPath = new URL('../../database/mappings/online-retail-v1.2.1-rule-candidate.json', import.meta.url)

test('v1.2 mapping records reversal assumptions, classifications, and one label per stable product code', async () => {
  const mapping = await loadMapping(mappingPath)
  assert.equal(mapping.version, '1.2.1-rule-candidate')
  assert.equal(mapping.approvalStatus, 'development-approved')
  assert.equal(mapping.decisionState.formalStakeholderApproval, 'pending')
  assert.deepEqual(mapping.productClassifications.nonMerchandiseStockCodes, ['DOT', 'POST', 'M', 'B'])
  assert.equal(mapping.productLabels.entries.length, 4070)
  assert.equal(new Set(mapping.productLabels.entries.map(({ stockCode }) => stockCode)).size, 4070)
  assert.equal(mapping.productLabels.entries.filter(({ reviewStatus }) => reviewStatus === 'reviewed').length, 7)
  assert.deepEqual(mapping.businessMetrics.filter(({ name }) => ['returns', 'net_sales', 'return_transactions'].includes(name))
    .map(({ name, status }) => [name, status]), [
      ['returns', 'development-approved'],
      ['net_sales', 'development-approved'],
      ['return_transactions', 'development-approved'],
    ])
  assert.match(mapping.businessMetrics.find(({ name }) => name === 'returns').definition, /not proof of physical returns or refunds/i)
})

test('v1.2.1 projections separate sales and reversals without joining labels onto source lines', async () => {
  const mapping = await loadMapping(mappingPath)
  const adapter = createDashboardAdapter(mapping)
  assert.match(adapter.sql, /i\."invoice_no" ILIKE 'C%'/)
  assert.match(adapter.sql, /l\."quantity" < 0 AND l\."unit_price" > 0/)
  assert.match(adapter.sql, /abs\(l\."quantity" \* l\."unit_price"\) ELSE 0::numeric END AS "returns"/)
  assert.match(adapter.sql, /i\."invoice_id"::text ELSE NULL::text END AS "return_id"/)
  assert.match(adapter.sql, /CASE WHEN p\."stock_code" NOT IN \('DOT', 'POST', 'M', 'B'\) THEN p\."stock_code" ELSE NULL::text END AS "product"/)
  assert.doesNotMatch(adapter.sql, /JOIN "retail_data"\."product_labels_v1_2_1_dev"/)
  assert.doesNotMatch(adapter.sql, /AS "product_label"/)
  assert.match(adapter.labelsSql, /CREATE VIEW "retail_data"\."product_labels_v1_2_1_dev"/)
  assert.match(adapter.sql, /CASE WHEN l\."quantity" > 0 AND l\."unit_price" > 0 AND i\."invoice_no" NOT ILIKE 'C%' THEN l\."quantity" ELSE 0 END AS "sale_units"/)
  assert.equal(adapter.config.columns.returns, 'returns')
  assert.equal(adapter.config.columns.returnId, 'return_id')
  assert.equal(adapter.config.columns.product, 'product')
  assert.equal(adapter.config.columns.productIdentifier, 'product_identifier')
  assert.equal(adapter.config.columns.merchandiseRankingEligible, 'merchandise_ranking_eligible')
  assert.deepEqual(adapter.config.productRankings, [
    { id: 'gross_sales', field: 'gross' },
    { id: 'paid_quantity', field: 'saleUnits' },
  ])
  assert.equal(adapter.config.defaultProductRanking, 'gross_sales')
  assert.deepEqual(adapter.config.productLabels, {
    schema: 'retail_data',
    view: 'product_labels_v1_2_1_dev',
    columns: { productIdentifier: 'product_identifier', displayLabel: 'display_label' },
  })
})

test('v1.2.0 rollback mapping keeps its original integrated projection definition', async () => {
  const prior = await loadMapping(new URL('../../database/mappings/online-retail-v1.2.0-rule-candidate.json', import.meta.url))
  const adapter = createDashboardAdapter(prior)
  assert.match(adapter.sql, /JOIN "retail_data"\."product_labels_v1_2_0_dev"/)
  assert.match(adapter.sql, /AS "product_label"/)
})

test('label and classification validation rejects duplicate codes or inconsistent ranking flags', async () => {
  const mapping = await loadMapping(mappingPath)
  const first = mapping.productLabels.entries[0]
  assert.throws(() => validateMapping({ ...mapping, productLabels: { ...mapping.productLabels, entries: [...mapping.productLabels.entries, first] } }))
  const corrupted = mapping.productLabels.entries.map((entry) => entry.stockCode === 'DOT'
    ? { ...entry, merchandiseRankingEligible: true } : entry)
  assert.throws(() => validateMapping({ ...mapping, productLabels: { ...mapping.productLabels, entries: corrupted } }))
})
