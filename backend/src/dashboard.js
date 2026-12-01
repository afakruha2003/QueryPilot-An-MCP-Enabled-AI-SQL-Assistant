import { readFile } from 'node:fs/promises'
import PDFDocument from 'pdfkit'
import { ApiError } from './passwords.js'

const identifierPattern = /^[a-z_][a-z0-9_]{0,62}$/
const metrics = {
  grossSales: 'Gross sales', returns: 'Returns', netSales: 'Net sales',
  totalOrders: 'Total orders', returnTransactions: 'Return transactions', averageOrderValue: 'Average order value',
}

function identifier(value) {
  if (typeof value !== 'string' || !identifierPattern.test(value)) throw new Error('Invalid analytics identifier')
  return '"' + value + '"'
}

async function loadDashboard(retail, { analyticsPath }) {
  if (!retail || !analyticsPath) return null
  try {
    const config = JSON.parse(await readFile(analyticsPath, 'utf8'))
    if (config.datasetId !== retail.dataset.id || config.version !== retail.dataset.version ||
        typeof config.currency !== 'string' || !/^[A-Z]{3}$/.test(config.currency)) {
      throw new Error('Invalid analytics configuration')
    }
    const relation = identifier(config.schema) + '.' + identifier(config.view)
    const fields = {}
    for (const key of ['gross', 'saleId', 'returns', 'returnId', 'date', 'country', 'product', 'saleUnits']) {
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
      country: 'text', product: 'text', saleUnits: 'numeric' }
    const projection = Object.entries(fields).map(([key, field]) => field + '::' + types[key] + ' AS "' + key + '"')
    await retail.retailPool.query('SELECT ' + projection.join(', ') + ' FROM ' + relation + ' LIMIT 0')
    return { ...retail, fields, projection: projection.join(', '), analyticsRelation: relation,
      currency: config.currency, ranking: config.productRanking }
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
    const column = dashboard.fields[field] + '::' + type
    const bind = '$' + values.length + '::' + type
    conditions.push(type === 'text' ? 'lower(' + column + ') = lower(' + bind + ')' : column + ' ' + operator + ' ' + bind)
  }
  if (filters.from && filters.to && filters.from > filters.to) throw bad()
  return { filters, values, where: conditions.length ? ' WHERE ' + conditions.join(' AND ') : '' }
}

function sum(field) {
  return 'CASE WHEN COUNT(*) = COUNT(' + field + ') THEN COALESCE(SUM(' + field + '),0) END'
}

async function queryDashboard(dashboard, query) {
  if (!dashboard) throw new ApiError(503, 'DASHBOARD_UNAVAILABLE', 'No approved analytics mapping is available.')
  const { dataset, fields, currency, ranking } = dashboard
  if ((query.dataset !== undefined && query.dataset !== dataset.id) ||
      (query.version !== undefined && query.version !== dataset.version)) {
    throw new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the dashboard.')
  }
  const { filters, values, where } = dashboardFilters(query, dashboard)
  const filtered = 'WITH filtered AS (SELECT ' + dashboard.projection + ' FROM ' + dashboard.analyticsRelation + where + ') '
  const gross = sum('gross')
  const returns = fields.returns ? sum('returns') : 'NULL::numeric'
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
    const products = ranking ? await group('product', ranking === 'saleUnits' ? '"saleUnits"' : 'gross', 10, true) : null
    await client.query('COMMIT')
    return {
      dataset, currency, filters, generatedAt: new Date().toISOString(), kpis,
      capabilities: { date: Boolean(fields.date), country: Boolean(fields.country), product: Boolean(fields.product) },
      monthly: monthly?.slice(0, 36).reverse() ?? null, countries: countries?.slice(0, 20) ?? null, products,
      limits: { monthly: (monthly?.length ?? 0) > 36, countries: (countries?.length ?? 0) > 20 },
      productRanking: ranking ?? null,
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function queryFilterOptions(dashboard, query) {
  if (!dashboard) throw new ApiError(503, 'DASHBOARD_UNAVAILABLE', 'No approved analytics mapping is available.')
  const field = query.field
  const column = field === 'country' ? dashboard.fields.country :
    field === 'product' ? dashboard.fields.product : null
  if (!column) throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Choose an available country or product filter.')
  if ((query.dataset !== undefined && query.dataset !== dashboard.dataset.id) ||
      (query.version !== undefined && query.version !== dashboard.dataset.version)) {
    throw new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the dashboard.')
  }
  const search = query.search ?? ''
  if (typeof search !== 'string' || search.length > 120 || search.includes('\0')) {
    throw new ApiError(400, 'INVALID_DASHBOARD_FILTER', 'Check the filter search text.')
  }
  const { rows } = await dashboard.retailPool.query(
    'SELECT DISTINCT ' + column + '::text AS value FROM ' + dashboard.analyticsRelation +
    ' WHERE ' + column + ' IS NOT NULL AND btrim(' + column + '::text) <> \'\'' +
    ' AND ($1 = \'\' OR strpos(lower(' + column + '::text), lower($1)) > 0)' +
    ' ORDER BY value LIMIT 51', [search.trim()],
  )
  return { options: rows.slice(0, 50).map(({ value }) => value), hasMore: rows.length > 50 }
}

async function reportPdf(result) {
  const labels = [result.dataset.label, ...Object.values(result.filters),
    ...(result.countries ?? []).map(({ label }) => label), ...(result.products ?? []).map(({ label }) => label)]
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
    for (const row of result.products ?? []) line(row.label + '  ' + value(row.value, result.productRanking === 'gross'))
  } finally {
    doc.end()
  }
  return output
}

export async function registerDashboard(app, { retail, route, requireSession, profile }) {
  const dashboard = await loadDashboard(retail, profile)
  app.get('/api/retail/dashboard/options', requireSession, route(async (req, res) => {
    res.json(await queryFilterOptions(dashboard, req.query))
  }))
  app.get('/api/retail/dashboard', requireSession, route(async (req, res) => {
    res.json(await queryDashboard(dashboard, req.query))
  }))
  app.get('/api/retail/dashboard.pdf', requireSession, route(async (req, res) => {
    const result = await queryDashboard(dashboard, req.query)
    const pdf = await reportPdf(result)
    res.attachment('dashboard-' + result.dataset.id + '.pdf').type('application/pdf').send(pdf)
  }))
  return dashboard
}
