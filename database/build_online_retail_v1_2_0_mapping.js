import dotenv from 'dotenv'
import pg from '../mcp-server/node_modules/pg/lib/index.js'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateMapping } from '../mcp-server/src/mapping.js'

const directory = resolve(fileURLToPath(new URL('.', import.meta.url)))
dotenv.config({ path: resolve(directory, '.env.local') })
dotenv.config({ path: resolve(directory, '..', 'mcp-server', '.env') })
dotenv.config({ path: resolve(directory, '..', '.env') })

const mappingPath = resolve(directory, 'mappings/online-retail-v1.2.0-rule-candidate.json')
const previousPath = resolve(directory, 'mappings/online-retail-v1.1.0-rule-candidate.json')
if (await readFile(mappingPath, 'utf8').then(() => true, () => false)) {
  throw new Error('The versioned mapping already exists; refusing to overwrite it.')
}
const connectionString = process.env.RETAIL_IMPORT_DATABASE_URL
if (!connectionString) throw new Error('The local database connection is not configured.')
const host = new URL(connectionString).hostname.replace(/^\[|\]$/g, '').toLowerCase()
if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Mapping generation is restricted to loopback PostgreSQL.')

const { Client } = pg
const client = new Client({ connectionString, application_name: 'querypilot-v1-2-mapping-builder' })
const reviewedLabels = new Map([
  ['22423', 'REGENCY CAKESTAND 3 TIER'],
  ['23843', 'PAPER CRAFT , LITTLE BIRDIE'],
  ['85123A', 'WHITE HANGING HEART T-LIGHT HOLDER'],
  ['47566', 'PARTY BUNTING'],
  ['85099B', 'JUMBO BAG RED RETROSPOT'],
  ['23166', 'MEDIUM CERAMIC TOP STORAGE JAR'],
  ['23084', 'RABBIT NIGHT LIGHT'],
])
const nonMerchandise = [
  { stockCode: 'DOT', classification: 'postage_service_charge', reason: 'Source description is DOTCOM POSTAGE.' },
  { stockCode: 'POST', classification: 'postage_service_charge', reason: 'Source description is POSTAGE.' },
  { stockCode: 'M', classification: 'manual_unclassified', reason: 'Source description is Manual; business nature is not specified.' },
  { stockCode: 'B', classification: 'financial_adjustment_candidate', reason: 'Source description is Adjust bad debt.' },
]
const notePattern = /^(?:\?|check|damaged?|damages|faulty|adjustments?|temp adjustment|website fixed|add stock\b|allocate stock\b|for online retail orders\b|amazon(?: adjustment)?|wrongly marked\b)/i

try {
  await client.connect()
  await client.query('BEGIN READ ONLY')
  const { rows: products } = await client.query(
    `SELECT stock_code FROM retail_data.products GROUP BY stock_code ORDER BY stock_code COLLATE "C"`,
  )
  const { rows: descriptions } = await client.query(
    `SELECT p.stock_code, p.description, count(*)::integer AS eligible_frequency
     FROM retail_data.invoice_lines AS l
     JOIN retail_data.invoices AS i USING (invoice_id)
     JOIN retail_data.products AS p USING (product_id)
     WHERE l.quantity > 0 AND l.unit_price > 0 AND i.invoice_no NOT ILIKE 'C%'
       AND p.description IS NOT NULL AND btrim(p.description) <> ''
     GROUP BY p.stock_code, p.description`,
  )
  const { rows: [source] } = await client.query('SELECT count(*)::integer AS line_count FROM retail_data.invoice_lines')
  await client.query('COMMIT')

  const frequencyByCode = new Map()
  for (const row of descriptions) {
    const normalized = row.description.trim().replace(/\s+/g, ' ')
    if (!frequencyByCode.has(row.stock_code)) frequencyByCode.set(row.stock_code, new Map())
    const variants = frequencyByCode.get(row.stock_code)
    variants.set(normalized, (variants.get(normalized) || 0) + row.eligible_frequency)
  }
  const reviewedByCode = new Map(nonMerchandise.map(({ stockCode, classification }) => [stockCode, classification]))
  const codes = new Set(nonMerchandise.map(({ stockCode }) => stockCode))
  const entries = products.map(({ stock_code: stockCode }) => {
    const candidates = [...(frequencyByCode.get(stockCode) || new Map())]
      .map(([description, frequency]) => ({ description, frequency }))
      .sort((left, right) => right.frequency - left.frequency ||
        (left.description < right.description ? -1 : left.description > right.description ? 1 : 0))
    const selected = candidates[0]
    const reviewed = reviewedLabels.get(stockCode)
    const operational = !reviewed && (!selected || notePattern.test(selected.description))
    const description = reviewed || (operational ? null : selected?.description || null)
    const displayLabel = description ? `${description} (${stockCode})` : stockCode
    const classification = reviewedByCode.get(stockCode) || 'merchandise_candidate'
    return {
      stockCode,
      displayLabel,
      reviewStatus: reviewed ? 'reviewed' : 'auto-generated-candidate',
      sourceDescription: selected?.description || null,
      sourceFrequency: selected?.frequency || 0,
      selectionBasis: reviewed ? 'user-reviewed-description' :
        operational ? 'stock-code-fallback-after-operational-note-screen' :
          selected ? 'most-frequent-eligible-paid-description' : 'stock-code-fallback-no-eligible-description',
      classification,
      merchandiseRankingEligible: !codes.has(stockCode),
    }
  })

  const mapping = JSON.parse(await readFile(previousPath, 'utf8'))
  mapping.version = '1.2.0-rule-candidate'
  mapping.productClassifications = {
    nonMerchandiseStockCodes: nonMerchandise.map(({ stockCode }) => stockCode),
    nonMerchandise,
    definition: 'Dataset-specific classification. These four StockCodes remain in overall eligible sales metrics but are excluded from merchandise product rankings.',
  }
  mapping.productLabels = {
    version: mapping.version,
    source: 'retail_data.products.description, selected using eligible paid source lines',
    selectionMethod: 'Most frequent trimmed and whitespace-normalized Description among positive-quantity, positive-price, non-C invoice lines; deterministic lexical tie-break. Known operational-note candidates use StockCode fallback. Seven labels explicitly reviewed from Phase 4.2 instructions; all others remain candidates.',
    fallback: 'StockCode',
    sourceLineCount: source.line_count,
    entries,
  }
  const financialReversal = {
    name: 'financial_reversal',
    requirement: 'required',
    source: 'retail_data.invoices.invoice_no, retail_data.invoice_lines.quantity, retail_data.invoice_lines.unit_price',
    definition: 'Local development assumption: C-prefixed, negative-quantity, positive-price lines are financial reversals. This does not establish physical product return or completed refund.',
  }
  const concepts = mapping.businessConcepts.filter(({ name }) => name !== 'return_identification')
  concepts.push(financialReversal, {
    name: 'physical_return_or_refund', requirement: 'unavailable', source: null,
    definition: 'The source does not prove physical returns or completed customer refunds; the Returns KPI uses a separately approved local financial-reversal assumption.',
  })
  mapping.businessConcepts = concepts
  mapping.approvedObjects = mapping.approvedObjects.filter(({ name }) => name !== 'analytics_v1_1_0_dev')
  mapping.approvedObjects.push({
    schema: 'retail_data', name: 'analytics_v1_2_0_dev',
    description: 'Versioned development analytics projection. Preserves all source lines; exposes gross sales and positive financial reversals separately; non-merchandise codes remain in totals but not product rankings.',
    columns: ['line_id', 'gross', 'sale_id', 'returns', 'return_id', 'date', 'country', 'product', 'sale_units', 'product_identifier', 'product_label', 'product_label_status', 'merchandise_ranking_eligible', 'merchandise_units'],
  }, {
    schema: 'retail_data', name: 'product_labels_v1_2_0_dev',
    description: 'One dataset-specific deterministic display-label candidate per StockCode. Labels are separate from product identity; review status is exposed.',
    columns: ['product_identifier', 'display_label', 'review_status', 'classification', 'merchandise_ranking_eligible'],
  })
  mapping.businessMetrics = mapping.businessMetrics.map((metric) => {
    if (metric.name === 'returns') return { ...metric, status: 'development-approved', definition: 'Positive magnitude SUM(ABS(Quantity * UnitPrice)) for C-prefixed InvoiceNo, Quantity < 0 and UnitPrice > 0. Approved local financial-reversal assumption; not proof of physical returns or refunds.' }
    if (metric.name === 'net_sales') return { ...metric, status: 'development-approved', definition: 'Gross Sales minus the separately calculated positive Returns reversal magnitude; subtract once. Reversal uses its own recorded transaction date.' }
    if (metric.name === 'return_transactions') return { ...metric, status: 'development-approved', definition: 'Count distinct eligible reversal (InvoiceNo, InvoiceDate) pairs represented by invoice_id; do not count reversal lines.' }
    return metric
  })
  mapping.productRankings = mapping.productRankings.map((ranking) => ({
    ...ranking,
    status: 'development-approved',
    definition: `${ranking.name === 'gross_sales' ? 'Rank by eligible paid merchandise gross revenue.' : 'Rank by eligible paid merchandise quantity.'} Group by stable StockCode; exclude only dataset-specific DOT, POST, M and B from merchandise ranking. Overall sales metrics still include these records.`,
  }))
  mapping.dashboardAdapter.view = 'analytics_v1_2_0_dev'
  mapping.dashboardAdapter.productLabelView = 'product_labels_v1_2_0_dev'
  mapping.dashboardAdapter.reversalEligibility = {
    quantityLessThan: 0,
    unitPriceGreaterThan: 0,
    includeInvoicePrefixCaseInsensitive: 'C',
  }
  mapping.notes = [
    'Local development business decisions approved by the user; formal stakeholder/baseline approval remains pending.',
    'Returns is a dataset-specific financial-reversal assumption derived from source-documented C cancellations; it does not claim a physical return or completed refund.',
    'Eligible reversals are positive ABS(Quantity * UnitPrice), C-prefixed InvoiceNo, negative Quantity and positive UnitPrice. Gross Sales excludes these rows; Net Sales subtracts Returns once.',
    'Return Transactions count distinct eligible (InvoiceNo, InvoiceDate) pairs through invoice_id, not source lines.',
    'DOT and POST are postage/service candidates, M is manual/unclassified, and B is a financial-adjustment candidate. These four remain in total eligible sales but are excluded from merchandise rankings pending formal accounting approval.',
    'StockCode remains product identity. A versioned one-row-per-code label mapping separates reviewed labels from auto-generated candidates and uses StockCode fallback for missing or operational-note candidates.',
    'All 541909 source line rows and original timestamps/identities remain preserved; the mapping and projections do not update historical data.',
    'The Dashboard consumes StockCode for identity/filtering/grouping and cannot display the separate product label field without Backend/Frontend integration.',
    'The Dashboard and MCP projections are generated from this versioned mapping; formal stakeholder approval is not fabricated.',
  ]
  validateMapping(mapping)
  await writeFile(mappingPath, JSON.stringify(mapping, null, 2) + '\n', { flag: 'wx' })
  console.log(`Created versioned mapping with ${entries.length} labels (${entries.filter(({ reviewStatus }) => reviewStatus === 'reviewed').length} reviewed, ${entries.filter(({ reviewStatus }) => reviewStatus !== 'reviewed').length} candidates); source line count ${source.line_count}.`)
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  throw error
} finally {
  await client.end().catch(() => {})
}
