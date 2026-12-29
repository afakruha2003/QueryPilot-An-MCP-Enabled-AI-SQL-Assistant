import { readFile } from 'node:fs/promises'
import PDFDocument from 'pdfkit'
import { ApiError } from '../middleware/api-error.js'

const identifierPattern = /^[a-z_][a-z0-9_]{0,62}$/
const metrics = {
  grossSales: 'Gross sales', returns: 'Returns', netSales: 'Net sales',
  totalOrders: 'Total orders', returnTransactions: 'Return transactions', averageOrderValue: 'Average order value',
}

const dashboardCaches = new WeakMap()
const DASHBOARD_CACHE_TTL_MS = 5000
const DASHBOARD_CACHE_MAX_ENTRIES = 64
const DASHBOARD_MAX_INFLIGHT_KEYS = 64

export function invalidateDashboardCache(dashboard) {
  if (!dashboard) return
  const cache = dashboardCaches.get(dashboard)
  if (cache) {
    cache.values.clear()
    cache.inflight.clear()
    cache.generation += 1
  }
}

function identifier(value) {
  if (typeof value !== 'string' || !identifierPattern.test(value)) throw new Error('Invalid analytics identifier')
  return '"' + value + '"'
}

export async function loadDashboard(retail, { analyticsPath }) {
  if (!retail || !analyticsPath) return null
  try {
    const config = JSON.parse(await readFile(analyticsPath, 'utf8'))
    if (config.datasetId !== retail.dataset.id || config.version !== retail.dataset.version ||
        typeof config.currency !== 'string' || !/^[A-Z]{3}$/.test(config.currency)) {
      throw new Error('Invalid analytics configuration')
    }
    const relation = identifier(config.schema) + '.' + identifier(config.view)
    const fields = {}
    for (const key of ['gross', 'saleId', 'returns', 'returnId', 'date', 'country', 'product', 'saleUnits',
      'productIdentifier', 'merchandiseRankingEligible']) {
      if (Object.hasOwn(config.columns, key)) fields[key] = identifier(config.columns[key])
    }
    if (!fields.gross || !fields.saleId) throw new Error('Missing core analytics fields')
    if (config.productRanking !== undefined &&
        (!fields.product || !['gross', 'saleUnits'].includes(config.productRanking) || !fields[config.productRanking])) {
      throw new Error('Invalid product ranking configuration')
    }
    const { rows: [metadata] } = await retail.retailPool.query(
      `SELECT relkind, has_table_privilege(oid, 'SELECT') AS readable
       FROM pg_class WHERE oid = to_regclass($1)`, [relation],
    )
    if (!metadata?.readable || !['v', 'm'].includes(metadata.relkind)) throw new Error('Approved analytics view required')
    const types = { gross: 'numeric', saleId: 'text', returns: 'numeric', returnId: 'text', date: 'date',
      country: 'text', product: 'text', saleUnits: 'numeric', productIdentifier: 'text',
      merchandiseRankingEligible: 'boolean' }
    const projection = Object.entries(fields).map(([key, field]) => field + '::' + types[key] + ' AS "' + key + '"')
    await retail.retailPool.query('SELECT ' + projection.join(', ') + ' FROM ' + relation + ' LIMIT 0')
    let productLabels
    if (config.productLabels !== undefined) {
      const labelConfig = config.productLabels
      if (!labelConfig || typeof labelConfig !== 'object' || !fields.productIdentifier ||
          !labelConfig.columns || !identifierPattern.test(labelConfig.schema || '') ||
          !identifierPattern.test(labelConfig.view || '')) throw new Error('Invalid product-label configuration')
      const labelColumns = {
        productIdentifier: identifier(labelConfig.columns.productIdentifier),
        displayLabel: identifier(labelConfig.columns.displayLabel),
      }
      const labelRelation = identifier(labelConfig.schema) + '.' + identifier(labelConfig.view)
      const { rows: [labelMetadata] } = await retail.retailPool.query(
        `SELECT relkind, has_table_privilege(oid, 'SELECT') AS readable
         FROM pg_class WHERE oid = to_regclass($1)`, [labelRelation],
      )
      if (!labelMetadata?.readable || !['v', 'm'].includes(labelMetadata.relkind)) {
        throw new Error('Approved product-label view required')
      }
      await retail.retailPool.query(
        `SELECT ${labelColumns.productIdentifier}::text, ${labelColumns.displayLabel}::text
         FROM ${labelRelation} LIMIT 0`,
      )
      const { rows: [duplicateLabel] } = await retail.retailPool.query(
        `SELECT ${labelColumns.productIdentifier}::text AS product_identifier
         FROM ${labelRelation} GROUP BY 1 HAVING count(*) > 1 LIMIT 1`,
      )
      if (duplicateLabel) throw new Error('Product-label identifiers must be unique')
      productLabels = { relation: labelRelation, fields: labelColumns }
    }
    const productRankings = config.productRankings === undefined ? [] : config.productRankings
    if (!Array.isArray(productRankings) || productRankings.some((ranking) =>
      !ranking || typeof ranking.id !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(ranking.id) ||
      !['gross', 'saleUnits'].includes(ranking.field) || !fields[ranking.field]) ||
      new Set(productRankings.map(({ id }) => id)).size !== productRankings.length) {
      throw new Error('Invalid product-ranking configuration')
    }
    if (config.defaultProductRanking !== undefined &&
        !productRankings.some(({ id }) => id === config.defaultProductRanking)) {
      throw new Error('Default product ranking is not configured')
    }
    const nullPolicies = config.nullPolicies === undefined ? {} : config.nullPolicies
    if (!nullPolicies || typeof nullPolicies !== 'object' || Array.isArray(nullPolicies) ||
        Object.entries(nullPolicies).some(([key, policy]) => !['returns'].includes(key) || !['zero', 'unknown'].includes(policy))) {
      throw new Error('Invalid analytics null policies')
    }
    return { ...retail, fields, nullPolicies, projection: projection.join(', '), analyticsRelation: relation,
      currency: config.currency, ranking: config.productRanking, productLabels, productRankings,
      defaultProductRanking: config.defaultProductRanking }
  } catch (error) {
    console.error('Retail analytics activation failed. Check the approved view and mapping.', error.code || error.name)
    return null
  }
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function dashboardFilters(query, dashboard) {
  const filters = {}
  const values = []
  const conditions = []
  const bad = () => new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Check the available filters and date range.')
  for (const [name, field, type, operator] of [
    ['from', 'date', 'date', '>='], ['to', 'date', 'date', '<='],
    ['country', 'country', 'text', '='], ['product', 'product', 'text', '='],
  ]) {
    const input = query[name]
    if (input === undefined || input === '') continue
    if (!dashboard.fields[field] || typeof input !== 'string' || input.length > 120 || input.includes('\0') ||
        (type === 'date' && !validDate(input))) throw bad()
    filters[name] = input
    values.push(input)
    const sourceField = field === 'product'
      ? dashboard.fields.productIdentifier || dashboard.fields.product : dashboard.fields[field]
    const column = sourceField + '::' + type
    const bind = '$' + values.length + '::' + type
    conditions.push(type === 'text' ? 'lower(' + column + ') = lower(' + bind + ')' : column + ' ' + operator + ' ' + bind)
  }
  if (filters.from && filters.to && filters.from > filters.to) throw bad()
  return { filters, values, where: conditions.length ? ' WHERE ' + conditions.join(' AND ') : '' }
}

function sum(field, nullPolicy = 'unknown') {
  return nullPolicy === 'zero'
    ? 'COALESCE(SUM(' + field + '),0)'
    : 'CASE WHEN COUNT(*) = COUNT(' + field + ') THEN COALESCE(SUM(' + field + '),0) END'
}

async function queryDashboardUncached(dashboard, query) {
  if (!dashboard) throw new ApiError(503, 'DASHBOARD_UNAVAILABLE', 'No approved analytics mapping is available.')
  const { dataset, fields, currency, ranking } = dashboard
  if ((query.dataset !== undefined && query.dataset !== dataset.id) ||
      (query.version !== undefined && query.version !== dataset.version)) {
    throw new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the dashboard.')
  }
  let selectedRanking
  if (dashboard.productRankings.length) {
    const rankingId = query.ranking ?? dashboard.defaultProductRanking
    selectedRanking = dashboard.productRankings.find(({ id }) => id === rankingId)
    if (!selectedRanking) throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Choose an available product ranking.')
  } else if (query.ranking !== undefined) {
    throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Product ranking selection is unavailable for this mapping.')
  }
  const rankingField = selectedRanking?.field || ranking
  const { filters, values, where } = dashboardFilters(query, dashboard)
  const filtered = 'WITH filtered AS (SELECT ' + dashboard.projection + ' FROM ' + dashboard.analyticsRelation + where + ') '
  const gross = sum('gross')
  const returns = fields.returns ? sum('returns', dashboard.nullPolicies?.returns) : 'NULL::numeric'
  const orderCount = 'COUNT(DISTINCT "saleId")'
  const client = await dashboard.retailPool.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const read = (sql) => client.query(filtered + sql, values)
    const { rows: [kpis] } = await read(
      `SELECT (${gross})::text AS "grossSales", (${returns})::text AS returns,
              ((${gross}) - (${returns}))::text AS "netSales", ${orderCount}::text AS "totalOrders",
              ${fields.returnId ? 'COUNT(DISTINCT "returnId")::text' : 'NULL::text'} AS "returnTransactions",
              ROUND((${gross}) / NULLIF(${orderCount}, 0), 2)::text AS "averageOrderValue" FROM filtered`,
    )
    const monthly = fields.date ? (await read(
      `SELECT to_char(date_trunc('month', date), 'YYYY-MM') AS period,
              (${gross})::text AS gross, (${returns})::text AS returns
       FROM filtered WHERE date IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 37`,
    )).rows : null
    const group = async (dimension, amount, limit, salesOnly = false) => (await read(
      'SELECT ' + dimension + ' AS label, (' + sum(amount) + ')::text AS value FROM filtered WHERE ' +
      dimension + ' IS NOT NULL' + (salesOnly ? ' AND "saleId" IS NOT NULL' : '') +
      ' GROUP BY 1 ORDER BY (' + sum(amount) + ') DESC NULLS LAST, 1 LIMIT ' + limit,
    )).rows
    const countries = fields.country ? await group('country', 'gross', 21) : null
    let products = null
    if (rankingField) {
      const productIdField = fields.productIdentifier ? '"productIdentifier"' : fields.product
      const rankField = rankingField === 'saleUnits' ? '"saleUnits"' : 'gross'
      const rankingCondition = fields.merchandiseRankingEligible
        ? ' AND "merchandiseRankingEligible" IS TRUE'
        : fields.product ? ' AND "product" IS NOT NULL' : ''
      const labelJoin = dashboard.productLabels
        ? ` LEFT JOIN ${dashboard.productLabels.relation} AS product_labels
             ON product_labels.${dashboard.productLabels.fields.productIdentifier} = ranked.product_id`
        : ''
      const displayLabel = dashboard.productLabels
        ? `COALESCE(product_labels.${dashboard.productLabels.fields.displayLabel}::text, ranked.product_id)`
        : 'ranked.product_id'
      products = (await read(
        `SELECT ranked.product_id AS label, ranked.product_id AS "productId",
                ${displayLabel} AS "displayLabel", ranked.value::text AS value
         FROM (
           SELECT ${productIdField}::text AS product_id, SUM(${rankField}) AS value
           FROM filtered
           WHERE "saleId" IS NOT NULL AND ${productIdField} IS NOT NULL${rankingCondition}
           GROUP BY 1 ORDER BY value DESC NULLS LAST, product_id LIMIT 10
         ) AS ranked${labelJoin}
         ORDER BY ranked.value DESC NULLS LAST, ranked.product_id`,
      )).rows
    }
    await client.query('COMMIT')
    return {
      dataset, currency, filters, generatedAt: new Date().toISOString(), kpis,
      capabilities: { date: Boolean(fields.date), country: Boolean(fields.country), product: Boolean(fields.product) },
      monthly: monthly?.slice(0, 36).reverse() ?? null, countries: countries?.slice(0, 20) ?? null, products,
      limits: { monthly: (monthly?.length ?? 0) > 36, countries: (countries?.length ?? 0) > 20 },
      productRanking: rankingField ?? null,
      ...(selectedRanking ? {
        productRankingId: selectedRanking.id,
        productRankings: dashboard.productRankings.map(({ id }) => id),
      } : {}),
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function queryDashboard(dashboard, query) {
  if (!dashboard) return queryDashboardUncached(dashboard, query)
  const key = JSON.stringify([
    dashboard.dataset.id, dashboard.dataset.version, dashboard.analyticsRelation,
    dashboard.currency, query.dataset ?? null, query.version ?? null, query.from ?? null,
    query.to ?? null, query.country ?? null, query.product ?? null, query.ranking ?? null,
  ])
  let cache = dashboardCaches.get(dashboard)
  if (!cache) {
    cache = { values: new Map(), inflight: new Map(), generation: 0 }
    dashboardCaches.set(dashboard, cache)
  }
  const now = Date.now()
  const entry = cache.values.get(key)
  if (entry && entry.expiresAt > now) return entry.value
  if (entry) cache.values.delete(key)
  if (cache.inflight.has(key)) return cache.inflight.get(key)
  if (cache.inflight.size >= DASHBOARD_MAX_INFLIGHT_KEYS) {
    throw new ApiError(503, 'DASHBOARD_BUSY', 'The dashboard is handling many distinct requests. Try again shortly.')
  }
  const generation = cache.generation
  let pending
  pending = queryDashboardUncached(dashboard, query).then((value) => {
    if (cache.generation === generation) {
      cache.values.set(key, { value, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS })
      while (cache.values.size > DASHBOARD_CACHE_MAX_ENTRIES) cache.values.delete(cache.values.keys().next().value)
    }
    return value
  }).finally(() => {
    if (cache.inflight.get(key) === pending) cache.inflight.delete(key)
  })
  cache.inflight.set(key, pending)
  return pending
}

export async function queryFilterOptions(dashboard, query) {
  if (!dashboard) throw new ApiError(503, 'DASHBOARD_UNAVAILABLE', 'No approved analytics mapping is available.')
  const field = query.field
  const column = field === 'country' ? dashboard.fields.country :
    field === 'product' ? dashboard.fields.productIdentifier || dashboard.fields.product : null
  if (!column) throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Choose an available country or product filter.')
  if ((query.dataset !== undefined && query.dataset !== dashboard.dataset.id) ||
      (query.version !== undefined && query.version !== dashboard.dataset.version)) {
    throw new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the dashboard.')
  }
  const search = query.search ?? ''
  if (typeof search !== 'string' || search.length > 120 || search.includes('\0')) {
    throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Check the filter search text.')
  }
  if (field === 'product' && dashboard.productLabels) {
    const valueColumn = 'analytics.' + column
    const labelColumn = 'product_labels.' + dashboard.productLabels.fields.displayLabel
    const { rows } = await dashboard.retailPool.query(
      `SELECT DISTINCT ${valueColumn}::text AS value,
              COALESCE(${labelColumn}::text, ${valueColumn}::text) AS label
       FROM ${dashboard.analyticsRelation} AS analytics
       LEFT JOIN ${dashboard.productLabels.relation} AS product_labels
         ON product_labels.${dashboard.productLabels.fields.productIdentifier} = ${valueColumn}
       WHERE ${valueColumn} IS NOT NULL AND btrim(${valueColumn}::text) <> ''
         AND ($1 = '' OR strpos(lower(${valueColumn}::text), lower($1)) > 0
              OR strpos(lower(${labelColumn}::text), lower($1)) > 0)
       ORDER BY label, value LIMIT 51`, [search.trim()],
    )
    return {
      options: rows.slice(0, 50).map(({ value }) => value),
      labeledOptions: rows.slice(0, 50).map(({ value, label }) => ({ value, label })),
      hasMore: rows.length > 50,
    }
  }
  const { rows } = await dashboard.retailPool.query(
    'SELECT DISTINCT ' + column + '::text AS value FROM ' + dashboard.analyticsRelation +
    ' WHERE ' + column + ' IS NOT NULL AND btrim(' + column + '::text) <> \'\'' +
    ' AND ($1 = \'\' OR strpos(lower(' + column + '::text), lower($1)) > 0)' +
    ' ORDER BY value LIMIT 51', [search.trim()],
  )
  return { options: rows.slice(0, 50).map(({ value }) => value), hasMore: rows.length > 50 }
}

export async function reportPdf(result) {
  const labels = [result.dataset.label, ...Object.values(result.filters),
    ...(result.countries ?? []).map(({ label }) => label),
    ...(result.products ?? []).map(({ displayLabel, label }) => displayLabel ?? label)]
  if (!process.env.RETAIL_PDF_FONT && labels.some((label) => /[^\x20-\x7E]/.test(label))) {
    throw new ApiError(503, 'REPORT_FONT_REQUIRED', 'The report needs a font that supports this dataset’s labels.')
  }
  const doc = new PDFDocument({ size: 'A4', margin: 52, info: { Title: 'QueryPilot Retail Performance Report' } })
  const chunks = []
  const output = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk))
    doc.once('end', () => resolve(Buffer.concat(chunks)))
    doc.once('error', reject)
  })
  try {
    if (process.env.RETAIL_PDF_FONT) doc.font(process.env.RETAIL_PDF_FONT)
    const heading = (text) => { doc.moveDown(0.8).fillColor('#173255').fontSize(15).text(text) }
    const line = (text) => doc.fillColor('#263446').fontSize(10).text(text, { lineGap: 3 })
    const value = (amount, money = true) => amount == null ? 'Unavailable' : amount + (money ? ' ' + result.currency : '')
    doc.fillColor('#173255').fontSize(24).text('Retail Performance Report')
    doc.moveDown(0.4)
    line(result.dataset.label + ' (' + result.dataset.id + ', version ' + result.dataset.version + ')')
    line('Generated (UTC) ' + result.generatedAt)
    line('Filters: ' + (Object.entries(result.filters).map(([name, filter]) => name + ' = ' + filter).join(', ') || 'All permitted records'))
    heading('Key performance indicators')
    for (const [key, name] of Object.entries(metrics)) {
      line(name + '  ' + value(result.kpis[key], !['totalOrders', 'returnTransactions'].includes(key)))
    }
    heading(result.limits.monthly ? 'Monthly sales trends (latest 36 periods)' : 'Monthly sales trends')
    if (!result.monthly?.length) line(result.monthly ? 'No matching results.' : 'Unavailable.')
    for (const row of result.monthly ?? []) {
      line(row.period + '  Gross ' + value(row.gross) + '   Returns ' + value(row.returns))
    }
    heading(result.limits.countries ? 'Gross sales by country (top 20)' : 'Gross sales by country')
    if (!result.countries?.length) line(result.countries ? 'No matching results.' : 'Unavailable.')
    for (const row of result.countries ?? []) line(row.label + '  ' + value(row.value))
    heading('Top-selling products')
    if (!result.products?.length) line(result.products ? 'No matching results.' : 'Unavailable.')
    for (const row of result.products ?? []) line((row.displayLabel ?? row.label) + '  ' + value(row.value, result.productRanking === 'gross'))
  } finally {
    doc.end()
  }
  return output
}
