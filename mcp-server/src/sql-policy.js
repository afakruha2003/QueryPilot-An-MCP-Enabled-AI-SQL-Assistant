import { parse, toSql } from 'pgsql-ast-parser'

const queryStatementTypes = new Set(['select', 'with', 'union', 'intersect', 'except'])
const forbiddenStatementTypes = new Set([
  'insert', 'update', 'delete', 'truncate', 'create', 'alter', 'drop', 'grant', 'revoke', 'copy',
])
const allowedFunctions = new Set([
  'abs', 'avg', 'ceil', 'ceiling', 'coalesce', 'concat', 'count', 'date_part', 'date_trunc',
  'floor', 'greatest', 'least', 'length', 'lower', 'max', 'min', 'nullif', 'round', 'substring',
  'sum', 'trim', 'upper', 'exists',
])
const allowedKeywords = new Set(['current_date', 'current_time', 'current_timestamp', 'false', 'null', 'true'])
const allowedCastTypes = new Set([
  'bigint', 'boolean', 'char', 'date', 'double precision', 'integer', 'interval', 'json', 'jsonb',
  'character', 'character varying', 'numeric', 'real', 'smallint', 'text', 'time', 'time with time zone',
  'time without time zone', 'timestamp', 'timestamp with time zone', 'timestamp without time zone',
  'timestamptz', 'uuid', 'varchar',
])

function inspectNode(node, state, cteNames) {
  if (Array.isArray(node)) {
    for (const child of node) inspectNode(child, state, cteNames)
    return
  }
  if (!node || typeof node !== 'object') return

  if (forbiddenStatementTypes.has(node.type)) state.fail('Data changes, DDL, privileges, and procedure calls are not allowed.')

  if (node.type === 'with') {
    for (const binding of node.bind || []) {
      const name = binding.alias?.name
      if (name) cteNames.add(name)
      inspectNode(binding.statement, state, cteNames)
    }
    inspectNode(node.in, state, cteNames)
    return
  }

  if (node.type === 'select' && (node.into || node.for)) {
    state.fail(node.into ? 'SELECT INTO is not allowed.' : 'Row-locking SELECT statements are not allowed.')
  }
  if (node.type === 'table') {
    const name = typeof node.name === 'string' ? { name: node.name } : node.name
    const tableName = String(name?.name || '')
    if (!tableName) state.fail('The query contains an invalid relation reference.')
    if (!cteNames.has(tableName)) {
      const schema = name.schema ? String(name.schema) : state.defaultSchema
      if (!state.allowedObjects.has(`${schema}.${tableName}`)) {
        state.fail(`Relation ${schema}.${tableName} is not approved for this mapping.`)
      }
    }
  }
  if (node.type === 'call') {
    const functionName = String(node.function?.name || '')
    const functionSchema = node.function?.schema
    if (!allowedFunctions.has(functionName) || (functionSchema && functionSchema !== 'pg_catalog')) {
      state.fail(`Function ${functionName || '(unknown)'} is not on the SQL safe-function allowlist.`)
    }
    if (node.filter || node.over) state.fail('Aggregate window/filter clauses are not enabled by the SQL policy.')
  }
  if (node.opSchema && node.opSchema !== 'pg_catalog') {
    state.fail('Schema-qualified non-catalog operators are not allowed.')
  }
  if (node.type === 'cast') {
    const castType = node.to?.name
    const castSchema = node.to?.schema
    if (!allowedCastTypes.has(castType) || (castSchema && castSchema !== 'pg_catalog')) {
      state.fail('Cast to an unapproved PostgreSQL type is not allowed.')
    }
  }
  if (node.type === 'keyword' && !allowedKeywords.has(String(node.keyword).toLowerCase())) {
    state.fail(`Keyword ${node.keyword} is not permitted by the SQL policy.`)
  }
  if (node.from?.some((source) => source.type === 'call')) {
    state.fail('Set-returning and table-valued functions are not allowed in FROM.')
  }

  for (const [key, value] of Object.entries(node)) {
    if (key !== 'name' && key !== 'function' && key !== 'alias') inspectNode(value, state, cteNames)
  }
}

export function validateReadOnlySql(sql, mapping) {
  if (typeof sql !== 'string' || sql.trim().length === 0 || sql.length > 20_000) {
    throw new Error('SQL must be a non-empty string of at most 20000 characters.')
  }
  if (!['approved', 'development-approved'].includes(mapping.approvalStatus) || mapping.approvedObjects.length === 0) {
    throw new Error('SQL execution is disabled until this mapping and its read objects are approved.')
  }
  let statements
  try {
    statements = parse(sql)
  } catch {
    throw new Error('SQL syntax is invalid or unsupported by the configured PostgreSQL parser.')
  }
  if (statements.length !== 1) throw new Error('Exactly one SQL statement is allowed.')
  const root = statements[0]
  const rootType = root?.type || 'select'
  if (!queryStatementTypes.has(rootType)) throw new Error('Only SELECT queries and read-only CTEs are allowed.')
  const state = {
    defaultSchema: mapping.defaultSchema.toLowerCase(),
    allowedObjects: new Set(mapping.approvedObjects.map(({ schema, name }) => `${schema}.${name}`)),
    fail(message) { throw new Error(message) },
  }
  inspectNode(root, state, new Set())
  return { sql: toSql.statement(root), statementType: rootType }
}

export const SQL_POLICY_LIMITS = Object.freeze({ maxSqlLength: 20_000, defaultPageSize: 50 })
