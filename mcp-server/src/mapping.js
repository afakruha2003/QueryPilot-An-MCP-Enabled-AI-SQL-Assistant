import { readFile } from 'node:fs/promises'

const identifierPattern = /^[a-z_][a-z0-9_]{0,62}$/
const entityFieldPattern = /^([a-z_][a-z0-9_]{0,62})\.([a-z_][a-z0-9_]{0,62})\.([a-z_][a-z0-9_]{0,62})$/

function isDeclaredEntityField(mapping, reference) {
  const match = entityFieldPattern.exec(reference || '')
  if (!match) return false
  const [, schema, table, column] = match
  return mapping.entities.some(({ name, source, fields, identifierField }) =>
    name === 'product' && source === `${schema}.${table}` &&
    fields.includes(column) && column === (identifierField || fields[0]))
}

export function validateMapping(mapping) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
    throw new Error('Mapping must be a JSON object.')
  }
  if (typeof mapping.datasetId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(mapping.datasetId)) {
    throw new Error('Mapping datasetId is invalid.')
  }
  if (typeof mapping.version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(mapping.version)) {
    throw new Error('Mapping version is invalid.')
  }
  if (!['draft', 'approved', 'development-approved'].includes(mapping.approvalStatus)) {
    throw new Error('Mapping approvalStatus is invalid.')
  }
  if (!['draft', 'approved'].includes(mapping.queryableObjectsStatus)) {
    throw new Error('Mapping queryableObjectsStatus must be draft or approved.')
  }
  if (typeof mapping.defaultSchema !== 'string' || !identifierPattern.test(mapping.defaultSchema)) {
    throw new Error('Mapping defaultSchema is invalid.')
  }
  if (mapping.discoverySchemas !== undefined &&
      (!Array.isArray(mapping.discoverySchemas) || mapping.discoverySchemas.length === 0 ||
       mapping.discoverySchemas.some((schema) => typeof schema !== 'string' || !identifierPattern.test(schema)))) {
    throw new Error('Mapping discoverySchemas is invalid.')
  }
  if (!Array.isArray(mapping.approvedObjects) || !Array.isArray(mapping.relationships) ||
      !Array.isArray(mapping.entities) || !Array.isArray(mapping.businessMetrics)) {
    throw new Error('Mapping collections are invalid.')
  }
  const objectKeys = new Set()
  for (const object of mapping.approvedObjects) {
    if (!object || typeof object !== 'object' || !identifierPattern.test(object.schema) ||
        !identifierPattern.test(object.name) || !Array.isArray(object.columns) || object.columns.length === 0 ||
        object.columns.some((column) => typeof column !== 'string' || !identifierPattern.test(column))) {
      throw new Error('An approved object definition is invalid.')
    }
    const key = `${object.schema}.${object.name}`
    if (objectKeys.has(key)) throw new Error(`Duplicate approved object: ${key}`)
    objectKeys.add(key)
    if (object.schema !== mapping.defaultSchema) throw new Error('Approved objects must use the configured default schema.')
    if (new Set(object.columns).size !== object.columns.length) throw new Error(`Approved object ${key} has duplicate columns.`)
  }
  for (const relationship of mapping.relationships) {
    if (!relationship || typeof relationship.from !== 'string' || typeof relationship.to !== 'string' ||
        typeof relationship.cardinality !== 'string' || typeof relationship.enforcedBy !== 'string') {
      throw new Error('A relationship definition is invalid.')
    }
  }
  for (const entity of mapping.entities) {
    if (!entity || typeof entity.name !== 'string' || typeof entity.source !== 'string' ||
        typeof entity.grain !== 'string' || !Array.isArray(entity.fields) ||
        entity.fields.some((field) => typeof field !== 'string') ||
        (entity.identifierField !== undefined &&
          (typeof entity.identifierField !== 'string' || !entity.fields.includes(entity.identifierField)))) {
      throw new Error('An entity definition is invalid.')
    }
  }
  for (const metric of mapping.businessMetrics) {
    if (!metric || typeof metric.name !== 'string' || !['approved', 'development-approved', 'pending-business-approval', 'unavailable'].includes(metric.status) ||
        (metric.status === 'approved' && typeof metric.definition !== 'string')) {
      throw new Error('A business metric definition is invalid.')
    }
    if (metric.nullAggregation !== undefined &&
        (!['zero', 'unknown'].includes(metric.nullAggregation) || typeof metric.nullSemantics !== 'string' || !metric.nullSemantics.trim())) {
      throw new Error('A business metric null aggregation policy is invalid.')
    }
  }
  if (mapping.decisionState !== undefined &&
      (!mapping.decisionState || mapping.decisionState.developmentRules !== 'approved' ||
       !['pending', 'approved'].includes(mapping.decisionState.formalStakeholderApproval))) {
    throw new Error('Mapping decisionState is invalid.')
  }
  if (mapping.businessConcepts !== undefined &&
      (!Array.isArray(mapping.businessConcepts) || mapping.businessConcepts.some((concept) =>
        !concept || typeof concept.name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(concept.name) ||
        !['required', 'optional', 'unavailable'].includes(concept.requirement) ||
        !(typeof concept.source === 'string' || concept.source === null) || typeof concept.definition !== 'string'))) {
    throw new Error('Mapping businessConcepts are invalid.')
  }
  if (mapping.currency !== undefined &&
      (!mapping.currency || typeof mapping.currency.code !== 'string' || !/^[A-Z]{3}$/.test(mapping.currency.code) ||
       typeof mapping.currency.source !== 'string' ||
       !['pending', 'approved'].includes(mapping.currency.formalStakeholderApproval))) {
    throw new Error('Mapping currency is invalid.')
  }
  if (mapping.timestampSemantics !== undefined &&
      (!mapping.timestampSemantics || typeof mapping.timestampSemantics.sourceColumn !== 'string' ||
       typeof mapping.timestampSemantics.meaning !== 'string' || typeof mapping.timestampSemantics.dataType !== 'string' ||
       typeof mapping.timestampSemantics.timeZone !== 'string' ||
       typeof mapping.timestampSemantics.timezoneConversionApplied !== 'boolean' ||
       !['pending', 'approved'].includes(mapping.timestampSemantics.formalStakeholderApproval))) {
    throw new Error('Mapping timestampSemantics are invalid.')
  }
  if (mapping.supportedFilters !== undefined &&
      (!Array.isArray(mapping.supportedFilters) || mapping.supportedFilters.some((filter) =>
        !filter || !['date', 'country', 'product'].includes(filter.name) || filter.status !== 'supported' ||
        typeof filter.sourceColumn !== 'string' || typeof filter.semantics !== 'string') ||
       new Set(mapping.supportedFilters.map((filter) => filter.name)).size !== mapping.supportedFilters.length)) {
    throw new Error('Mapping supportedFilters are invalid.')
  }
  if (mapping.productRankings !== undefined &&
      (!Array.isArray(mapping.productRankings) || mapping.productRankings.some((ranking) =>
        !ranking || !['gross_sales', 'paid_quantity'].includes(ranking.name) ||
        !['gross_sales', 'paid_sales_units'].includes(ranking.metric) ||
        (ranking.name === 'gross_sales' && ranking.metric !== 'gross_sales') ||
        (ranking.name === 'paid_quantity' && ranking.metric !== 'paid_sales_units') ||
        !isDeclaredEntityField(mapping, ranking.groupBy) ||
        !['pending-business-approval', 'development-approved', 'approved'].includes(ranking.status) ||
        typeof ranking.definition !== 'string') ||
       new Set(mapping.productRankings.map((ranking) => ranking.name)).size !== mapping.productRankings.length)) {
    throw new Error('Mapping productRankings are invalid.')
  }
  if (mapping.productClassifications !== undefined) {
    const codes = mapping.productClassifications.nonMerchandiseStockCodes
    const classifications = mapping.productClassifications.nonMerchandise
    if (!mapping.productClassifications || !Array.isArray(codes) ||
        codes.some((code) => typeof code !== 'string' || code.length === 0) ||
        new Set(codes).size !== codes.length || !Array.isArray(classifications) ||
        classifications.some((entry) => !entry || typeof entry.stockCode !== 'string' ||
          typeof entry.classification !== 'string' || typeof entry.reason !== 'string') ||
        new Set(classifications.map(({ stockCode }) => stockCode)).size !== classifications.length ||
        typeof mapping.productClassifications.definition !== 'string') {
      throw new Error('Mapping productClassifications are invalid.')
    }
    if (classifications.length !== codes.length || classifications.some(({ stockCode }) => !codes.includes(stockCode))) {
      throw new Error('Non-merchandise classifications must match the exclusion codes exactly.')
    }
  }
  if (mapping.productLabels !== undefined) {
    const labels = mapping.productLabels
    if (!labels || labels.version !== mapping.version || !Array.isArray(labels.entries) || labels.entries.length === 0 ||
        typeof labels.selectionMethod !== 'string' || typeof labels.fallback !== 'string') {
      throw new Error('Mapping productLabels are invalid.')
    }
    const codes = new Set()
    for (const entry of labels.entries) {
      if (!entry || typeof entry.stockCode !== 'string' || !entry.stockCode || codes.has(entry.stockCode) ||
          typeof entry.displayLabel !== 'string' || !entry.displayLabel ||
          !['reviewed', 'auto-generated-candidate'].includes(entry.reviewStatus) ||
          typeof entry.merchandiseRankingEligible !== 'boolean' || typeof entry.classification !== 'string' ||
          !(typeof entry.sourceDescription === 'string' || entry.sourceDescription === null) ||
          !(Number.isInteger(entry.sourceFrequency) && entry.sourceFrequency >= 0) ||
          typeof entry.selectionBasis !== 'string') {
        throw new Error('A product label entry is invalid or duplicated.')
      }
      codes.add(entry.stockCode)
    }
    const excluded = new Set(mapping.productClassifications?.nonMerchandiseStockCodes || [])
    if (labels.entries.some((entry) => entry.merchandiseRankingEligible === excluded.has(entry.stockCode)) ||
        [...excluded].some((code) => !codes.has(code))) {
      throw new Error('Product labels do not match the configured merchandise ranking exclusions.')
    }
  }
  if (mapping.approvalStatus === 'approved' && mapping.approvedObjects.length === 0) {
    throw new Error('An approved mapping must expose at least one approved object.')
  }
  if (mapping.approvalStatus === 'development-approved' &&
      mapping.decisionState?.formalStakeholderApproval !== 'pending') {
    throw new Error('Development activation must keep formal stakeholder approval pending.')
  }
  if (mapping.dashboardAdapter !== undefined) {
    const adapter = mapping.dashboardAdapter
    const id = (value) => typeof value === 'string' && identifierPattern.test(value)
    if (adapter?.existingView === true) {
      const approvedView = mapping.approvedObjects.find(({ schema, name }) =>
        schema === adapter.schema && name === adapter.view)
      const columns = adapter.columns
      const labelView = adapter.productLabelView === undefined ? null :
        mapping.approvedObjects.find(({ schema, name }) => schema === adapter.schema && name === adapter.productLabelView)
      if (!id(adapter.schema) || !id(adapter.view) || !approvedView || !columns ||
          !id(columns.gross) || !id(columns.saleId) ||
          Object.entries(columns).some(([key, value]) =>
            !['gross', 'saleId', 'returns', 'returnId', 'date', 'country', 'product', 'saleUnits',
              'productIdentifier', 'merchandiseRankingEligible'].includes(key) || !id(value) || !approvedView.columns.includes(value)) ||
          !['gross', 'saleUnits'].includes(adapter.productRanking) || !/^[A-Z]{3}$/.test(adapter.currency) ||
          (adapter.productLabelView !== undefined && (!id(adapter.productLabelView) || !labelView ||
            !labelView.columns.includes('product_identifier') || !labelView.columns.includes('display_label')))) {
        throw new Error('Existing Dashboard view mapping is invalid.')
      }
    } else if (!adapter || !id(adapter.schema) || !id(adapter.view) || !adapter.source || !adapter.eligibility ||
        Object.values(adapter.source).some((value) => !id(value)) ||
        !Number.isFinite(adapter.eligibility.quantityGreaterThan) ||
        !Number.isFinite(adapter.eligibility.unitPriceGreaterThan) ||
        typeof adapter.eligibility.excludeInvoicePrefixCaseInsensitive !== 'string' ||
        adapter.orderIdentity !== adapter.source.invoiceKey ||
        !['gross', 'saleUnits'].includes(adapter.productRanking) || !/^[A-Z]{3}$/.test(adapter.currency) ||
        (adapter.productLabelView !== undefined && !id(adapter.productLabelView)) ||
        (adapter.separateProductLabelProjection !== undefined && typeof adapter.separateProductLabelProjection !== 'boolean') ||
        (adapter.reversalEligibility !== undefined &&
          (!Number.isFinite(adapter.reversalEligibility.quantityLessThan) ||
           !Number.isFinite(adapter.reversalEligibility.unitPriceGreaterThan) ||
           typeof adapter.reversalEligibility.includeInvoicePrefixCaseInsensitive !== 'string'))) {
      throw new Error('Dashboard adapter mapping is invalid.')
    }
  }
  return mapping
}

export async function loadMapping(filePath) {
  return validateMapping(JSON.parse(await readFile(filePath, 'utf8')))
}

export function isMappingApproved(mapping) {
  return ['approved', 'development-approved'].includes(mapping.approvalStatus) &&
    mapping.queryableObjectsStatus === 'approved' && mapping.approvedObjects.length > 0
}
