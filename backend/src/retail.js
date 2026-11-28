import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { ApiError } from './passwords.js'

const labels = {
  invoice: 'Invoice #', date: 'Transaction date', product: 'Product description',
  units: 'Units', gross: 'Gross line amount', country: 'Territory', status: 'Status',
}
const identifier = /^[a-z_][a-z0-9_]{0,62}$/
function quote(name) {
  if (typeof name !== 'string' || !identifier.test(name)) throw new Error('Invalid retail identifier')
  return '"' + name + '"'
}

const unavailable = () => new ApiError(503, 'RETAIL_UNAVAILABLE', 'No approved retail dataset is available.')
const invalid = () => new ApiError(400, 'INVALID_RETAIL_FILTER', 'Check the retail filters and page number.')

async function loadRetail({ browsePath: path, readUrl: connectionString }) {
  if (!path || !connectionString) return null
  const retailPool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000, statement_timeout: 3000 })
  retailPool.on('error', (error) => console.error('Retail read connection failed', error.code || error.name))
  try {
    const config = JSON.parse(await readFile(path, 'utf8'))
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(config.datasetId || '') ||
        !/^[a-zA-Z0-9_.-]{1,64}$/.test(config.version || '') ||
        typeof config.label !== 'string' || !config.label.trim() || config.label.length > 100 ||
        !config.columns || typeof config.columns !== 'object' || Array.isArray(config.columns)) {
      throw new Error('Invalid retail browse configuration')
    }
    const relation = quote(config.schema) + '.' + quote(config.view)
    const key = quote(config.key)
    const columns = Object.entries(labels)
      .filter(([field]) => Object.hasOwn(config.columns, field))
      .map(([field, label]) => ({ field, label, sql: quote(config.columns[field]) }))
    if (!columns.some(({ field }) => field === 'invoice') || !columns.some(({ field }) => field === 'product')) {
      throw new Error('Missing core retail browse columns')
    }
    const expressions = columns.map(({ field, sql }) => sql + '::text AS "' + field + '"').join(', ')
    const { rows: [metadata] } = await retailPool.query(
      `SELECT c.relkind, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
              has_table_privilege(c.oid, 'SELECT') AS readable,
              has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') AS writable
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_roles r ON r.rolname = current_user WHERE n.nspname = $1 AND c.relname = $2`,
      [config.schema, config.view],
    )
    if (!metadata || !['v', 'm'].includes(metadata.relkind) || !metadata.readable || metadata.writable ||
        metadata.rolsuper || metadata.rolcreaterole || metadata.rolcreatedb || metadata.rolbypassrls) {
      throw new Error('Retail browsing requires an approved view and a restricted read role')
    }
    await retailPool.query('SELECT ' + key + ', ' + expressions + ' FROM ' + relation + ' LIMIT 0')
    const dataset = { id: config.datasetId, version: config.version, label: config.label }
    return { retailPool, dataset, relation, key, columns, expressions }
  } catch (error) {
    console.error('Retail browsing activation failed. Check the approved view, columns and read-only role.', error.code || error.name)
    await retailPool.end()
    return null
  }
}

function parseFilters(query, retail) {
  const inputs = {}
  for (const field of ['search', 'country', 'status']) {
    const value = query[field]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 120 || value.includes('\0')) throw invalid()
    if (value.trim()) inputs[field] = value.trim()
  }
  const available = new Map(retail.columns.map(({ field, sql }) => [field, sql]))
  const params = []
  const conditions = []
  if (inputs.search) {
    params.push(inputs.search)
    conditions.push('(' + ['invoice', 'product']
      .map((field) => 'strpos(lower(' + available.get(field) + '::text), lower($1)) > 0').join(' OR ') + ')')
  }
  for (const field of ['country', 'status']) {
    if (!inputs[field]) continue
    if (!available.has(field)) throw invalid()
    params.push(inputs[field])
    conditions.push('lower(' + available.get(field) + '::text) = lower($' + params.length + ')')
  }
  return { inputs, params, where: conditions.length ? ' WHERE ' + conditions.join(' AND ') : '' }
}

async function readRows(retail, filters, limit, offset) {
  const { params, where } = filters
  const binds = [...params, limit, offset]
  const client = await retail.retailPool.connect()
  try {
    await client.query('BEGIN READ ONLY')
    const result = await client.query(
      'SELECT ' + retail.expressions + ' FROM ' + retail.relation + where +
      ' ORDER BY ' + retail.key + ' LIMIT $' + (binds.length - 1) + ' OFFSET $' + binds.length, binds,
    )
    await client.query('COMMIT')
    return result.rows
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

function csvCell(value) {
  let text = String(value ?? '')
  if (/^[\t\r\n]/.test(text) || /^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text)) text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

export async function registerRetail(app, { route, requireSession, profile }) {
  const retail = await loadRetail(profile)
  function activeRetail(req, _res, next) {
    if (!retail) return next(unavailable())
    if ((req.query.dataset !== undefined && req.query.dataset !== retail.dataset.id) ||
        (req.query.version !== undefined && req.query.version !== retail.dataset.version)) {
      return next(new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the page.'))
    }
    next()
  }

  app.get('/api/retail/records', requireSession, activeRetail, route(async (req, res) => {
    const page = req.query.page ?? '1'
    const size = req.query.size ?? '50'
    if (typeof page !== 'string' || !/^[1-9][0-9]{0,3}$/.test(page) || !['50', '100', '250'].includes(size)) {
      throw invalid()
    }
    const filters = parseFilters(req.query, retail)
    const rows = await readRows(retail, filters, Number(size) + 1, (Number(page) - 1) * Number(size))
    res.json({
      dataset: retail.dataset,
      columns: retail.columns.map(({ field, label }) => ({ field, label })),
      filters: filters.inputs,
      page: Number(page),
      rows: rows.slice(0, Number(size)),
      hasNext: rows.length > Number(size),
    })
  }))

  app.get('/api/retail/records.csv', requireSession, activeRetail, route(async (req, res) => {
    const filters = parseFilters(req.query, retail)
    const cap = 5000
    const rows = await readRows(retail, filters, cap + 1, 0)
    const generatedAt = new Date().toISOString()
    const metadata = [retail.dataset.id, retail.dataset.version, generatedAt,
      JSON.stringify(filters.inputs), rows.length > cap ? 'Limited to ' + cap + ' records' : 'Complete']
    const lines = [
      ['Dataset', 'Version', 'Generated at (UTC)', 'Applied filters', 'Export status',
        ...retail.columns.map(({ label }) => label)],
      ...(rows.length ? rows.slice(0, cap).map((row) => [
        ...metadata, ...retail.columns.map(({ field }) => row[field]),
      ]) : [[...metadata.slice(0, 4), 'No matching records', ...retail.columns.map(() => '')]]),
    ]
    res.attachment('retail-' + retail.dataset.id + '.csv')
      .type('text/csv; charset=utf-8')
      .send('\uFEFF' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n')
  }))
  return retail
}
