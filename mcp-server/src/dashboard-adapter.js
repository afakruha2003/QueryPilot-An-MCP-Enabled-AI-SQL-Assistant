import { validateMapping } from './mapping.js'

const quote = (value) => '"' + value.replaceAll('"', '""') + '"'

/** Generate the Express Dashboard's view and adapter config from the active semantic mapping. */
export function createDashboardAdapter(mapping) {
  validateMapping(mapping)
  const model = mapping.dashboardAdapter
  if (!model) throw new Error('The mapping does not define a Dashboard adapter.')
  if (model.existingView === true) {
    const rankingField = (metric) => metric === 'gross_sales' ? 'gross' :
      metric === 'paid_sales_units' ? 'saleUnits' : null
    const productRankings = (mapping.productRankings || []).map(({ name, metric }) => {
      const field = rankingField(metric)
      if (!field) throw new Error(`The Dashboard adapter does not support ranking metric ${metric}.`)
      return { id: name, field }
    })
    const defaultProductRanking = productRankings.find(({ field }) => field === model.productRanking)?.id
    const nullPolicy = mapping.businessMetrics.find((metric) => metric.name === 'returns')?.nullAggregation
    return {
      sql: null,
      labelsSql: null,
      config: {
        datasetId: mapping.datasetId,
        version: mapping.version,
        schema: model.schema,
        view: model.view,
        currency: model.currency,
        productRanking: model.productRanking,
        ...(defaultProductRanking ? { defaultProductRanking } : {}),
        productRankings,
        columns: model.columns,
        ...(nullPolicy ? { nullPolicies: { returns: nullPolicy } } : {}),
        ...(model.productLabelView ? { productLabels: {
          schema: model.schema,
          view: model.productLabelView,
          columns: { productIdentifier: 'product_identifier', displayLabel: 'display_label' },
        } } : {}),
      },
    }
  }
  const s = model.source
  const relation = (schema, table) => `${quote(schema)}.${quote(table)}`
  const col = (alias, name) => `${alias}.${quote(name)}`
  const eligible = [
    `${col('l', s.quantity)} > ${model.eligibility.quantityGreaterThan}`,
    `${col('l', s.unitPrice)} > ${model.eligibility.unitPriceGreaterThan}`,
    `${col('i', s.invoiceNumber)} NOT ILIKE '${model.eligibility.excludeInvoicePrefixCaseInsensitive.replaceAll("'", "''")}%'`,
  ].join(' AND ')
  const reversal = model.reversalEligibility ? [
    `${col('i', s.invoiceNumber)} ILIKE '${model.reversalEligibility.includeInvoicePrefixCaseInsensitive.replaceAll("'", "''")}%'`,
    `${col('l', s.quantity)} < ${model.reversalEligibility.quantityLessThan}`,
    `${col('l', s.unitPrice)} > ${model.reversalEligibility.unitPriceGreaterThan}`,
  ].join(' AND ') : null
  const labelMap = mapping.productLabels
  const classificationByCode = new Map((mapping.productClassifications?.nonMerchandise || []).map(({ stockCode, classification }) => [stockCode, classification]))
  const excludedCodes = mapping.productClassifications?.nonMerchandiseStockCodes || []
  if (labelMap && !model.productLabelView) throw new Error('The mapping does not define a product label view.')
  const labelsInAnalytics = Boolean(labelMap && !model.separateProductLabelProjection)
  const textLiteral = (value) => value === null ? 'NULL' : "'" + value.replaceAll("'", "''") + "'"
  const rankingEligible = labelsInAnalytics
    ? 'labels.merchandise_ranking_eligible'
    : excludedCodes.length
      ? `${col('p', s.productIdentifier)} NOT IN (${excludedCodes.map(textLiteral).join(', ')})`
      : 'true'
  const labelRows = (labelMap?.entries || []).map((entry) => `(${textLiteral(entry.stockCode)}, ${textLiteral(entry.displayLabel)}, ${textLiteral(entry.reviewStatus)}, ${textLiteral(classificationByCode.get(entry.stockCode) || entry.classification)}, ${entry.merchandiseRankingEligible})`)
  const labelsView = labelMap ? `${relation(model.schema, model.productLabelView)}` : null
  const labelsSql = labelMap ? `CREATE VIEW ${labelsView} AS
SELECT labels.stock_code AS ${quote('product_identifier')},
       labels.display_label AS ${quote('display_label')},
       labels.review_status AS ${quote('review_status')},
       labels.classification AS ${quote('classification')},
       labels.merchandise_ranking_eligible AS ${quote('merchandise_ranking_eligible')}
FROM (VALUES ${labelRows.join(',\n')}) AS labels(stock_code, display_label, review_status, classification, merchandise_ranking_eligible)` : null
  const view = relation(model.schema, model.view)
  const sql = `CREATE VIEW ${view} AS
SELECT
  ${col('l', s.linePrimaryKey)} AS ${quote('line_id')},
  CASE WHEN ${eligible} THEN ${col('l', s.quantity)} * ${col('l', s.unitPrice)} ELSE 0::numeric END AS ${quote('gross')},
  CASE WHEN ${eligible} THEN ${col('i', model.orderIdentity)}::text ELSE NULL::text END AS ${quote('sale_id')},
  ${reversal ? `CASE WHEN ${reversal} THEN abs(${col('l', s.quantity)} * ${col('l', s.unitPrice)}) ELSE 0::numeric END AS ${quote('returns')},\n  CASE WHEN ${reversal} THEN ${col('i', model.orderIdentity)}::text ELSE NULL::text END AS ${quote('return_id')},` : ''}
  ${col('i', s.invoiceTimestamp)}::date AS ${quote('date')},
  ${col('c', s.countryName)} AS ${quote('country')},
  ${labelMap ? `CASE WHEN ${rankingEligible} THEN ${col('p', s.productIdentifier)} ELSE NULL::text END` : col('p', s.productIdentifier)} AS ${quote('product')},
  CASE WHEN ${eligible} THEN ${col('l', s.quantity)} ELSE 0 END AS ${quote('sale_units')},
  ${col('p', s.productIdentifier)} AS ${quote('product_identifier')},
  ${labelsInAnalytics ? `labels.display_label AS ${quote('product_label')},\n  labels.review_status AS ${quote('product_label_status')},\n  ${rankingEligible} AS ${quote('merchandise_ranking_eligible')},\n  CASE WHEN ${eligible} AND ${rankingEligible} THEN ${col('l', s.quantity)} ELSE 0 END AS ${quote('merchandise_units')}` : `CASE WHEN ${rankingEligible} THEN true ELSE false END AS ${quote('merchandise_ranking_eligible')},\n  CASE WHEN ${eligible} AND ${rankingEligible} THEN ${col('l', s.quantity)} ELSE 0 END AS ${quote('merchandise_units')}`}
FROM ${relation(model.schema, s.lineTable)} AS l
JOIN ${relation(model.schema, s.invoiceTable)} AS i USING (${quote(s.invoiceKey)})
JOIN ${relation(model.schema, s.productTable)} AS p USING (${quote(s.productKey)})
JOIN ${relation(model.schema, s.countryTable)} AS c USING (${quote(s.countryKey)})
${labelsInAnalytics ? `JOIN ${labelsView} AS labels ON labels.product_identifier = ${col('p', s.productIdentifier)}` : ''}`
  const config = {
    datasetId: mapping.datasetId,
    version: mapping.version,
    schema: model.schema,
    view: model.view,
    currency: model.currency,
    productRanking: model.productRanking,
    defaultProductRanking: mapping.productRankings?.find(({ metric }) =>
      (metric === 'gross_sales' && model.productRanking === 'gross') ||
      (metric === 'paid_sales_units' && model.productRanking === 'saleUnits'))?.name,
    productRankings: (mapping.productRankings || []).map(({ name, metric }) => {
      const field = metric === 'gross_sales' ? 'gross' : metric === 'paid_sales_units' ? 'saleUnits' : null
      if (!field) throw new Error(`The Dashboard adapter does not support ranking metric ${metric}.`)
      return { id: name, field }
    }),
    columns: {
      gross: 'gross', saleId: 'sale_id', date: 'date', country: 'country',
      product: 'product', saleUnits: 'sale_units',
      productIdentifier: 'product_identifier',
      merchandiseRankingEligible: 'merchandise_ranking_eligible',
      ...(reversal ? { returns: 'returns', returnId: 'return_id' } : {}),
    },
    ...(mapping.businessMetrics.some((metric) => metric.name === 'returns' && metric.nullAggregation)
      ? { nullPolicies: { returns: mapping.businessMetrics.find((metric) => metric.name === 'returns').nullAggregation } }
      : {}),
    ...(labelMap ? { productLabels: {
      schema: model.schema,
      view: model.productLabelView,
      columns: { productIdentifier: 'product_identifier', displayLabel: 'display_label' },
    } } : {}),
  }
  return { sql, config, labelsSql }
}
