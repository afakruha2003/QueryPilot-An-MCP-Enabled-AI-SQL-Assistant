import pg from 'pg'
import { Query } from 'pg'
import { isMappingApproved } from './mapping.js'

const { Pool } = pg

export function createDatabase({ connectionString, queryTimeoutMs, mapping }) {
  if (!connectionString) return null
  if (mapping.approvalStatus === 'development-approved') {
    let hostname
    try { hostname = new URL(connectionString).hostname.replace(/^\[|\]$/g, '').toLowerCase() } catch {}
    if (!['localhost', '127.0.0.1', '::1'].includes(hostname)) {
      throw new Error('Development-approved mappings may connect only to a loopback PostgreSQL host.')
    }
  }
  const pool = new Pool({
    connectionString,
    max: 4,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    statement_timeout: queryTimeoutMs,
    query_timeout: queryTimeoutMs + 1000,
    application_name: 'querypilot-mcp-readonly',
  })
  pool.on('error', (error) => console.error('MCP database pool error:', error.code || error.name))

  async function assertSafeRole(client) {
    const result = await client.query(
      `SELECT role.rolsuper, role.rolcreaterole, role.rolcreatedb, role.rolbypassrls,
              pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_schema
       FROM pg_catalog.pg_roles AS role WHERE role.rolname = current_user`,
    )
    const role = result.rows[0]
    if (!role || role.rolsuper || role.rolcreaterole || role.rolcreatedb || role.rolbypassrls || role.can_create_schema) {
      throw new Error('Configured MCP database role has unsafe privileges.')
    }
    if (isMappingApproved(mapping)) {
      for (const object of mapping.approvedObjects) {
        const privilege = await client.query(
          `SELECT relation.relkind,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'SELECT') AS can_select,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'INSERT') AS can_insert,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'UPDATE') AS can_update,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'DELETE') AS can_delete,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'TRUNCATE') AS can_truncate,
                  pg_catalog.has_table_privilege(current_user, relation.oid, 'TRIGGER') AS can_trigger
           FROM pg_catalog.pg_class AS relation
           JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
           WHERE namespace.nspname = $1 AND relation.relname = $2`,
          [object.schema, object.name],
        )
        const value = privilege.rows[0]
        if (!value || value.relkind !== 'v' || !value.can_select || value.can_insert || value.can_update ||
            value.can_delete || value.can_truncate || value.can_trigger) {
          throw new Error(`Configured role must have SELECT-only access to approved view ${object.schema}.${object.name}.`)
        }
      }
    }
  }

  async function describeApprovedView(schema, name) {
    const object = mapping.approvedObjects.find((entry) => entry.schema === schema && entry.name === name)
    if (!object || !isMappingApproved(mapping)) throw new Error('Requested view is not approved by the active mapping.')
    const client = await pool.connect()
    try {
      await assertSafeRole(client)
      const result = await client.query(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position`,
        [schema, name],
      )
      const available = new Map(result.rows.map((column) => [column.column_name, column]))
      if (available.size !== object.columns.length) {
        throw new Error('Approved mapping column list must exactly match the approved view projection.')
      }
      const columns = object.columns.map((columnName) => {
        const actual = available.get(columnName)
        if (!actual) throw new Error('Approved mapping references a missing view column.')
        return { name: columnName, dataType: actual.data_type, nullable: actual.is_nullable === 'YES' }
      })
      return { schema, name, description: object.description || '', columns }
    } finally {
      client.release()
    }
  }

  async function listAuthorizedObjects() {
    if (!mapping.discoverySchemas?.length) throw new Error('Mapping must explicitly configure discoverySchemas.')
    const client = await pool.connect()
    try {
      await assertSafeRole(client)
      const result = await client.query(
        `SELECT namespace.nspname AS schema, relation.relname AS name,
                CASE relation.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized_view'
                  WHEN 'f' THEN 'foreign_table' ELSE 'table' END AS kind,
                COALESCE(pg_catalog.obj_description(relation.oid, 'pg_class'), '') AS description,
                COALESCE(array_agg(attribute.attname::text ORDER BY attribute.attnum)
                  FILTER (WHERE attribute.attnum IS NOT NULL AND
                    pg_catalog.has_column_privilege(current_user, relation.oid, attribute.attnum, 'SELECT')), ARRAY[]::text[]) AS columns
         FROM pg_catalog.pg_class AS relation
         JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
         LEFT JOIN pg_catalog.pg_attribute AS attribute
           ON attribute.attrelid = relation.oid AND attribute.attnum > 0 AND NOT attribute.attisdropped
         WHERE namespace.nspname = ANY($1::text[])
           AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
           AND pg_catalog.has_schema_privilege(current_user, namespace.oid, 'USAGE')
           AND pg_catalog.has_table_privilege(current_user, relation.oid, 'SELECT')
         GROUP BY namespace.nspname, relation.relname, relation.relkind, relation.oid
         ORDER BY namespace.nspname, relation.relname`,
        [mapping.discoverySchemas],
      )
      const identity = await client.query('SELECT current_database() AS database_name, current_user AS connected_role')
      return {
        databaseName: identity.rows[0].database_name,
        connectedRole: identity.rows[0].connected_role,
        schemas: mapping.discoverySchemas,
        objects: result.rows.map((row) => ({ ...row, columns: row.columns.map(String) })),
      }
    } finally {
      client.release()
    }
  }

  async function describeAuthorizedObject(schema, name) {
    const discovered = await listAuthorizedObjects()
    const object = discovered.objects.find((entry) => entry.schema === schema && entry.name === name)
    if (!object) throw new Error('Requested object is not accessible to the configured database role.')
    const client = await pool.connect()
    try {
      const result = await client.query(
        `SELECT attribute.attname AS column_name, pg_catalog.format_type(attribute.atttypid, attribute.atttypmod) AS data_type,
                CASE WHEN attribute.attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable
         FROM pg_catalog.pg_class AS relation
         JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
         JOIN pg_catalog.pg_attribute AS attribute ON attribute.attrelid = relation.oid
         WHERE namespace.nspname = $1 AND relation.relname = $2
           AND attribute.attnum > 0 AND NOT attribute.attisdropped
           AND pg_catalog.has_column_privilege(current_user, relation.oid, attribute.attnum, 'SELECT')
         ORDER BY attribute.attnum`,
        [schema, name],
      )
      return {
        databaseName: discovered.databaseName,
        schema,
        name,
        kind: object.kind,
        description: object.description,
        columns: result.rows.map((column) => ({
          name: column.column_name,
          dataType: column.data_type,
          nullable: column.is_nullable === 'YES',
        })),
      }
    } finally {
      client.release()
    }
  }

  async function validateApprovedMapping() {
    if (!isMappingApproved(mapping)) return
    for (const object of mapping.approvedObjects) await describeApprovedView(object.schema, object.name)
  }

  async function validateRuntimeProfile() {
    const client = await pool.connect()
    try {
      await assertSafeRole(client)
      const { rows: [identity] } = await client.query(
        `SELECT current_database() AS database_name, current_user AS connected_role,
                pg_catalog.has_schema_privilege(current_user, $1, 'USAGE') AS default_schema_usable`,
        [mapping.defaultSchema],
      )
      if (!identity?.default_schema_usable) throw new Error('Configured role cannot use the mapping default schema.')
      return { databaseName: identity.database_name, connectedRole: identity.connected_role }
    } finally {
      client.release()
    }
  }

  async function executeReadOnlyQuery({ sql, pageSize, offset, maxPageSize, maxResultRows, signal }) {
    if (!isMappingApproved(mapping)) throw new Error('SQL execution is disabled until a mapping is approved.')
    if (signal?.aborted) throw new Error('Query was cancelled.')
    if (offset >= maxResultRows) {
      return { columns: [], rows: [], pageSize, offset, hasMore: false, truncated: true, datasetId: mapping.datasetId, mappingVersion: mapping.version }
    }
    const boundedPage = Math.min(pageSize, maxPageSize, maxResultRows - offset)
    const client = await pool.connect()
    let transactionOpen = false
    try {
      await assertSafeRole(client)
      await client.query('BEGIN READ ONLY')
      transactionOpen = true
      await client.query("SELECT pg_catalog.set_config('search_path', $1, true)", [`pg_catalog, ${mapping.defaultSchema}`])
      await client.query("SELECT pg_catalog.set_config('statement_timeout', $1, true)", [`${queryTimeoutMs}ms`])
      await client.query("SELECT pg_catalog.set_config('lock_timeout', $1, true)", ['1000ms'])
      await client.query("SELECT pg_catalog.set_config('idle_in_transaction_session_timeout', $1, true)", ['5000ms'])
      if (signal?.aborted) throw new Error('Query was cancelled.')

      const queryText = `SELECT * FROM (${sql}) AS querypilot_limited LIMIT $1 OFFSET $2`
      const result = await runCancellableQuery(client, queryText, [boundedPage + 1, offset], signal)
      const hasExtraPageRow = result.rows.length > boundedPage
      const rows = result.rows.slice(0, boundedPage)
      const columns = (result.fields || []).map((field) => field.name)
      const truncated = offset + rows.length >= maxResultRows && hasExtraPageRow
      await client.query('COMMIT')
      transactionOpen = false
      return {
        columns,
        rows,
        pageSize: boundedPage,
        offset,
        hasMore: hasExtraPageRow && !truncated,
        truncated,
        datasetId: mapping.datasetId,
        mappingVersion: mapping.version,
      }
    } catch (error) {
      if (transactionOpen) {
        try { await client.query('ROLLBACK') } catch { /* connection will be discarded by node-postgres if broken */ }
      }
      throw error
    } finally {
      client.release()
    }
  }

  return { pool, describeApprovedView, describeAuthorizedObject, listAuthorizedObjects, executeReadOnlyQuery,
    validateApprovedMapping, validateRuntimeProfile }
}

function runCancellableQuery(client, text, values, signal) {
  return new Promise((resolve, reject) => {
    const query = new Query(text, values, (error, result) => {
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(result)
    })
    const onAbort = () => client.cancel(client, query)
    if (signal?.aborted) {
      reject(new Error('Query was cancelled.'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    client.query(query)
  })
}
