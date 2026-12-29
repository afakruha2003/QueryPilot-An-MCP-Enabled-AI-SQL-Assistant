import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/server'
import { isMappingApproved } from './mapping.js'

function result(value) {
  const safeValue = JSON.parse(JSON.stringify(value))
  return { content: [{ type: 'text', text: JSON.stringify(safeValue) }], structuredContent: safeValue }
}

function toolError(code, message) {
  const safeValue = { error: { code, message } }
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(safeValue) }] }
}

function safeTool(handler, runtime) {
  return async (...args) => {
    let lease
    try {
      lease = runtime.acquire()
      return await handler(...args, lease.snapshot)
    } catch (error) {
      const detail = error?.message || ''
      const policyPrefixes = [
        'SQL must be', 'SQL syntax is', 'Exactly one SQL', 'Only SELECT', 'Data changes,',
        'Row-locking SELECT', 'SELECT INTO', 'Relation ', 'Function ', 'Keyword ',
        'Aggregate window/filter', 'Set-returning and table-valued',
      ]
      const approved = detail.includes('approved') || detail.includes('not approved')
      const cancelled = detail.includes('cancelled')
      const rejected = policyPrefixes.some((prefix) => detail.startsWith(prefix))
      const code = approved ? 'NOT_APPROVED' : cancelled ? 'QUERY_CANCELLED' : rejected ? 'QUERY_REJECTED' : 'SERVICE_UNAVAILABLE'
      const message = approved || rejected || cancelled ? detail : 'The database operation failed or exceeded a configured limit.'
      if (code === 'SERVICE_UNAVAILABLE') console.error('MCP tool failed:', error?.code || error?.name || 'Error')
      return toolError(code, message)
    } finally {
      lease?.release()
    }
  }
}

export function createMcpServer({ runtime, maxPageSize, maxResultRows }) {
  const server = new McpServer({ name: 'querypilot-database', version: '0.1.0' }, { capabilities: { tools: {} } })

  server.registerTool('list_tables', {
    title: 'List authorized database objects',
    description: 'Discover objects visible to the restricted database role in the active mapping’s configured schemas.',
    inputSchema: z.object({}),
    outputSchema: z.object({ datasetId: z.string(), mappingVersion: z.string(), approvalStatus: z.enum(['draft', 'approved', 'development-approved']), queryableObjectsStatus: z.enum(['draft', 'approved']),
      databaseName: z.string(), connectedRole: z.string(), schemas: z.array(z.string()),
      tables: z.array(z.object({ schema: z.string(), name: z.string(), kind: z.string(), description: z.string(), columns: z.array(z.string()) })),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safeTool(async (_params, _context, { mapping, database }) => {
    if (!database) throw new Error('Database is not configured.')
    const discovery = await database.listAuthorizedObjects()
    return result({
      datasetId: mapping.datasetId,
      mappingVersion: mapping.version,
      approvalStatus: mapping.approvalStatus,
      queryableObjectsStatus: mapping.queryableObjectsStatus,
      databaseName: discovery.databaseName,
      connectedRole: discovery.connectedRole,
      schemas: discovery.schemas,
      tables: discovery.objects,
    })
  }, runtime))

  server.registerTool('describe_table', {
    title: 'Describe an authorized database object',
    description: 'Return column names and PostgreSQL types only for an object readable by the restricted database role.',
    inputSchema: z.object({ schema: z.string().min(1).max(63), table: z.string().min(1).max(63) }),
    outputSchema: z.object({ datasetId: z.string(), mappingVersion: z.string(), table: z.object({
      schema: z.string(), name: z.string(), description: z.string(),
      columns: z.array(z.object({ name: z.string(), dataType: z.string(), nullable: z.boolean() })),
    }) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safeTool(async ({ schema, table }, _context, { mapping, database }) => {
    if (!database) throw new Error('Database is not configured.')
    return result({ datasetId: mapping.datasetId, mappingVersion: mapping.version, table: await database.describeAuthorizedObject(schema, table) })
  }, runtime))

  server.registerTool('get_relationships', {
    title: 'Get approved relationships',
    description: 'Return only relationships in the active approved mapping.',
    inputSchema: z.object({}),
    outputSchema: z.object({ datasetId: z.string(), mappingVersion: z.string(), approvalStatus: z.enum(['draft', 'approved', 'development-approved']), relationships: z.array(z.object({
      from: z.string(), to: z.string(), cardinality: z.string(), enforcedBy: z.string(), exposeToAssistant: z.boolean().optional(),
    })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safeTool(async (_params, _context, { mapping }) => result({
    datasetId: mapping.datasetId,
    mappingVersion: mapping.version,
    approvalStatus: mapping.approvalStatus,
    relationships: isMappingApproved(mapping) ? mapping.relationships.filter((relationship) => relationship.exposeToAssistant !== false) : [],
  }), runtime))

  server.registerTool('get_semantic_mapping', {
    title: 'Get semantic mapping',
    description: 'Return the active mapping version and its explicitly approved or pending business definitions.',
    inputSchema: z.object({}),
    outputSchema: z.object({ datasetId: z.string(), mappingVersion: z.string(), approvalStatus: z.enum(['draft', 'approved', 'development-approved']), queryableObjectsStatus: z.enum(['draft', 'approved']),
      entities: z.array(z.object({ name: z.string(), source: z.string(), grain: z.string(), fields: z.array(z.string()), identifierField: z.string().optional() })),
      businessMetrics: z.array(z.object({ name: z.string(), status: z.enum(['approved', 'development-approved', 'pending-business-approval', 'unavailable']), definition: z.string().nullable(), nullAggregation: z.enum(['zero', 'unknown']).optional(), nullSemantics: z.string().optional() })),
      decisionState: z.object({ developmentRules: z.literal('approved'), formalStakeholderApproval: z.enum(['pending', 'approved']) }).optional(),
      businessConcepts: z.array(z.object({ name: z.string(), requirement: z.enum(['required', 'optional', 'unavailable']), source: z.string().nullable(), definition: z.string() })).optional(),
      currency: z.object({ code: z.string(), source: z.string(), formalStakeholderApproval: z.enum(['pending', 'approved']) }).optional(),
      timestampSemantics: z.object({ sourceColumn: z.string(), meaning: z.string(), dataType: z.string(), timeZone: z.string(), timezoneConversionApplied: z.boolean(), formalStakeholderApproval: z.enum(['pending', 'approved']) }).optional(),
      supportedFilters: z.array(z.object({ name: z.enum(['date', 'country', 'product']), status: z.literal('supported'), sourceColumn: z.string(), semantics: z.string() })).optional(),
      productRankings: z.array(z.object({ name: z.enum(['gross_sales', 'paid_quantity']), metric: z.enum(['gross_sales', 'paid_sales_units']), groupBy: z.string(), status: z.enum(['development-approved', 'pending-business-approval', 'approved']), definition: z.string() })).optional(),
      productClassifications: z.object({ nonMerchandiseStockCodes: z.array(z.string()), definition: z.string() }).optional(),
      productLabelMapping: z.object({ version: z.string(), view: z.string(), entries: z.number().int(), reviewedEntries: z.number().int(), candidateEntries: z.number().int(), selectionMethod: z.string(), fallback: z.string() }).optional(),
      notes: z.array(z.string()),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safeTool(async (_params, _context, { mapping }) => result({
    datasetId: mapping.datasetId,
    mappingVersion: mapping.version,
    approvalStatus: mapping.approvalStatus,
    queryableObjectsStatus: mapping.queryableObjectsStatus,
    entities: mapping.entities,
    businessMetrics: mapping.businessMetrics,
    ...(mapping.decisionState ? { decisionState: mapping.decisionState } : {}),
    ...(mapping.businessConcepts ? { businessConcepts: mapping.businessConcepts } : {}),
    ...(mapping.currency ? { currency: mapping.currency } : {}),
    ...(mapping.timestampSemantics ? { timestampSemantics: mapping.timestampSemantics } : {}),
    ...(mapping.supportedFilters ? { supportedFilters: mapping.supportedFilters } : {}),
    ...(mapping.productRankings ? { productRankings: mapping.productRankings } : {}),
    ...(mapping.productClassifications ? { productClassifications: {
      nonMerchandiseStockCodes: mapping.productClassifications.nonMerchandiseStockCodes,
      definition: mapping.productClassifications.definition,
    } } : {}),
    ...(mapping.productLabels ? { productLabelMapping: {
      version: mapping.productLabels.version,
      view: mapping.dashboardAdapter?.productLabelView || '',
      entries: mapping.productLabels.entries.length,
      reviewedEntries: mapping.productLabels.entries.filter(({ reviewStatus }) => reviewStatus === 'reviewed').length,
      candidateEntries: mapping.productLabels.entries.filter(({ reviewStatus }) => reviewStatus === 'auto-generated-candidate').length,
      selectionMethod: mapping.productLabels.selectionMethod,
      fallback: mapping.productLabels.fallback,
    } } : {}),
    notes: mapping.notes || [],
  }), runtime))

  server.registerTool('execute_read_only_query', {
    title: 'Execute a safe read-only query',
    description: 'Run one structurally validated SELECT against approved views in a read-only transaction. Pages are capped and the response identifies the active dataset and mapping version.',
    inputSchema: z.object({
      sql: z.string().min(1).max(20_000),
      pageSize: z.number().int().min(1).max(maxPageSize).default(50),
      offset: z.number().int().min(0).max(maxResultRows).default(0),
    }),
    outputSchema: z.object({ datasetId: z.string(), mappingVersion: z.string(), columns: z.array(z.string()),
      rows: z.array(z.record(z.string(), z.unknown())), pageSize: z.number(), offset: z.number(),
      hasMore: z.boolean(), truncated: z.boolean(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safeTool(async ({ sql, pageSize, offset }, context, { mapping, database }) => {
    if (!database) throw new Error('Database is not configured.')
    const { validateReadOnlySql } = await import('./sql-policy.js')
    const validated = validateReadOnlySql(sql, mapping)
    const query = await database.executeReadOnlyQuery({
      sql: validated.sql,
      pageSize,
      offset,
      maxPageSize,
      maxResultRows,
      signal: context.signal,
    })
    return result(query)
  }, runtime))

  return server
}
