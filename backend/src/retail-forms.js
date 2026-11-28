import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { ApiError } from './passwords.js'

const token = /^[a-z_][a-z0-9_]{0,62}$/
function identifier(value) {
  if (typeof value !== 'string' || !token.test(value)) throw new Error('Invalid form identifier')
  return '"' + value + '"'
}
function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100) throw new Error('Invalid label')
  return value
}
const unavailable = () => new ApiError(503, 'FORMS_UNAVAILABLE', 'No approved retail forms are available.')
const badForm = (message) => new ApiError(400, 'INVALID_FORM', message)
const notFound = () => new ApiError(404, 'RECORD_NOT_FOUND', 'The requested form or record was not found.')

function compileForm(raw) {
  const table = identifier(raw.schema) + '.' + identifier(raw.table)
  const key = identifier(raw.key)
  const version = identifier(raw.versionColumn)
  if (key === version || !Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > 30) {
    throw new Error('Invalid form definition')
  }
  const columns = new Set([key, version])
  const fields = raw.fields.map((field) => {
    const column = identifier(field.column)
    if (columns.has(column)) throw new Error('Duplicate or protected form column')
    columns.add(column)
    const entry = {
      name: field.column, column, label: label(field.label), type: field.type, required: field.required === true,
    }
    switch (field.type) {
      case 'text':
        if (!Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 2000) {
          throw new Error('Invalid text length')
        }
        return { ...entry, maxLength: field.maxLength }
      case 'integer': return entry
      case 'choice':
        if (!Array.isArray(field.options) || !field.options.length || field.options.length > 100 ||
            field.options.some((option) => typeof option !== 'string' || !option || option.length > 100 || option.includes('\0')) ||
            new Set(field.options).size !== field.options.length) throw new Error('Invalid choices')
        return { ...entry, options: field.options }
      case 'reference':
        return {
          ...entry,
          lookup: identifier(field.lookup.schema) + '.' + identifier(field.lookup.view),
          lookupKey: identifier(field.lookup.key),
          lookupLabel: identifier(field.lookup.label),
        }
      default: throw new Error('Unsupported form field type')
    }
  })
  return {
    id: raw.id, label: label(raw.label), table, key, version, fields,
    select: key + '::text AS id, ' + version + '::text AS version, jsonb_build_object(' +
      fields.map(({ name, column }) => "'" + name + "', " + column + '::text').join(', ') + ') AS values',
  }
}

async function loadForms(dataset, { formsPath: configPath, writeUrl: connectionString }) {
  if (!dataset || !configPath || !connectionString) return null
  const pool = new pg.Pool({ connectionString, statement_timeout: 3500, connectionTimeoutMillis: 3000, max: 4 })
  pool.on('error', (error) => console.error('Retail form connection failed', error.code || error.name))
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    if (config.datasetId !== dataset.id || config.version !== dataset.version ||
        !Array.isArray(config.forms) || !config.forms.length || config.forms.length > 20) throw new Error('Invalid form configuration')
    const { rows: [role] } = await pool.query(
      'SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    )
    if (!role || Object.values(role).some(Boolean)) throw new Error('Restricted write role required')
    const forms = new Map()
    for (const raw of config.forms) {
      identifier(raw.id)
      if (forms.has(raw.id)) throw new Error('Duplicate form')
      const form = compileForm(raw)
      const { rows: [permissions] } = await pool.query(
        `SELECT c.relkind, pg_has_role(c.relowner, 'MEMBER') AS owns,
                has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') AS broad_write
         FROM pg_class c WHERE c.oid = to_regclass($1)`, [form.table],
      )
      if (!permissions || permissions.relkind !== 'r' || permissions.owns || permissions.broad_write) {
        throw new Error('Form role requires column-scoped permissions on an operational table')
      }
      await pool.query('SELECT ' + form.select + ' FROM ' + form.table + ' LIMIT 0')
      for (const field of form.fields) {
        const { rows: [grant] } = await pool.query(
          `SELECT has_column_privilege($1, $2, 'INSERT') AS can_insert,
                  has_column_privilege($1, $2, 'UPDATE') AS can_update`, [form.table, field.name],
        )
        if (!grant.can_insert || !grant.can_update) throw new Error('Missing field permissions')
        if (field.lookup) {
          await pool.query('SELECT ' + field.lookupKey + ', ' + field.lookupLabel + ' FROM ' + field.lookup + ' LIMIT 0')
        }
      }
      forms.set(form.id, form)
    }
    await pool.query('SELECT id FROM retail_audit.form_events LIMIT 0')
    return { forms, pool }
  } catch (error) {
    console.error('Retail form activation failed. Check configuration and column grants.', error.code || error.name)
    await pool.end()
    return null
  }
}

async function optionsFor(pool, field) {
  if (field.type !== 'reference') return field.options
  const { rows } = await pool.query(
    'SELECT ' + field.lookupKey + '::text AS value, ' + field.lookupLabel + '::text AS label FROM ' +
      field.lookup + ' ORDER BY ' + field.lookupLabel + ', ' + field.lookupKey + ' LIMIT 201',
  )
  if (rows.length > 200) throw new ApiError(503, 'TOO_MANY_FORM_OPTIONS', 'This reference field needs a narrower selection list.')
  return rows
}

async function validate(client, form, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some((name) => !form.fields.some((field) => field.name === name))) {
    throw badForm('Send only approved form fields.')
  }
  const values = []
  for (const field of form.fields) {
    const value = input[field.name]
    if (value == null || value === '') {
      if (field.required) throw badForm(field.label + ' is required.')
      values.push(null)
      continue
    }
    if (typeof value !== 'string' || value.includes('\0')) throw badForm('Check ' + field.label + '.')
    if (field.type === 'text' && [...value].length > field.maxLength) throw badForm(field.label + ' exceeds its length limit.')
    if (field.type === 'integer' && (!/^-?\d{1,10}$/.test(value) || Number(value) < -2147483648 || Number(value) > 2147483647)) {
      throw badForm(field.label + ' must be a valid integer.')
    }
    if (field.type === 'choice' && !field.options.includes(value)) throw badForm('Select a valid ' + field.label + '.')
    if (field.lookup) {
      if (value.length > 120) throw badForm('Select a valid ' + field.label + '.')
      const { rowCount } = await client.query(
        'SELECT 1 FROM ' + field.lookup + ' WHERE ' + field.lookupKey + '::text = $1 LIMIT 1', [value],
      )
      if (!rowCount) throw badForm('Select an available ' + field.label + '.')
    }
    values.push(value)
  }
  return values
}

async function save(pool, dataset, form, actor, body, id) {
  if (body?.dataset !== dataset.id || body?.configurationVersion !== dataset.version) {
    throw new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The approved configuration changed. Reload the form.')
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    let previous = null
    if (id !== undefined) {
      const { rows } = await client.query(
        'SELECT ' + form.select + ' FROM ' + form.table + ' WHERE ' + form.key + '::text = $1 FOR UPDATE', [id],
      )
      previous = rows[0]
      if (!previous) throw notFound()
      if (previous.version !== body.recordVersion) {
        throw new ApiError(409, 'STALE_RECORD', 'The record changed since it was opened. Load it again before saving.')
      }
    }
    const values = await validate(client, form, body.values)
    const columns = form.fields.map(({ column }) => column)
    const placeholders = columns.map((_column, index) => '$' + (index + 1))
    const statement = previous
      ? 'UPDATE ' + form.table + ' SET ' + columns.map((column, index) => column + ' = ' + placeholders[index]).join(', ') +
        ', ' + form.version + ' = ' + form.version + ' + 1 WHERE ' + form.key + '::text = $' + (values.length + 1)
      : 'INSERT INTO ' + form.table + ' (' + columns.join(', ') + ') VALUES (' + placeholders.join(', ') + ')'
    const { rows: [record] } = await client.query(
      statement + ' RETURNING ' + form.select, previous ? [...values, id] : values,
    )
    await client.query(
      `INSERT INTO retail_audit.form_events
         (dataset_id, mapping_version, actor_id, actor_username, action, target_type, target_id, old_values, new_values)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [dataset.id, dataset.version, actor.id, actor.username, previous ? 'retail.updated' : 'retail.created',
        form.id, record.id, previous?.values ?? null, record.values],
    )
    await client.query('COMMIT')
    return record
  } catch (error) {
    await client.query('ROLLBACK')
    if (['23502', '23503', '23505', '23514', '22001', '22P02'].includes(error.code)) {
      throw badForm('The record violates a data rule. Check the values and related-record selections.')
    }
    throw error
  } finally {
    client.release()
  }
}

export async function registerRetailForms(app, { dataset, route, requireSession, requireAdmin, profile }) {
  const active = await loadForms(dataset, profile)
  const guard = [requireSession, requireAdmin, (_req, _res, next) => active ? next() : next(unavailable())]
  function formFor(req) {
    const form = active.forms.get(req.params.form)
    if (!form) throw notFound()
    return form
  }
  app.get('/api/retail/forms', ...guard, (_req, res) => res.json({
    dataset, forms: Array.from(active.forms.values(), ({ id, label }) => ({ id, label })),
  }))
  app.get('/api/retail/forms/:form', ...guard, route(async (req, res) => {
    const form = formFor(req)
    const fields = await Promise.all(form.fields.map(async ({ name, label, type, required, maxLength, ...field }) => ({
      name, label, type, required, maxLength, options: await optionsFor(active.pool, { ...field, type }),
    })))
    res.json({ fields })
  }))
  app.get('/api/retail/forms/:form/records/:id', ...guard, route(async (req, res) => {
    const form = formFor(req)
    const { rows: [record] } = await active.pool.query(
      'SELECT ' + form.select + ' FROM ' + form.table + ' WHERE ' + form.key + '::text = $1', [req.params.id],
    )
    if (!record) throw notFound()
    res.json({ record })
  }))
  app.post('/api/retail/forms/:form/records', ...guard, route(async (req, res) => {
    res.status(201).json({ record: await save(active.pool, dataset, formFor(req), req.account, req.body) })
  }))
  app.put('/api/retail/forms/:form/records/:id', ...guard, route(async (req, res) => {
    res.json({ record: await save(active.pool, dataset, formFor(req), req.account, req.body, req.params.id) })
  }))
  app.get('/api/retail/audit', ...guard, route(async (req, res) => {
    const before = req.query.before ?? null
    if (before !== null && (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before) ||
        BigInt(before) > 9223372036854775807n)) throw badForm('Invalid audit cursor.')
    const { rows } = await active.pool.query(
      `SELECT id, actor_username AS "actorUsername", action, target_type AS "targetType", target_id AS "targetId",
              occurred_at AS "occurredAt", old_values AS "oldValues", new_values AS "newValues"
       FROM retail_audit.form_events WHERE dataset_id = $1 AND ($2::bigint IS NULL OR id < $2)
       ORDER BY id DESC LIMIT 51`, [dataset.id, before],
    )
    res.json({ events: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null })
  }))
  return active
}
