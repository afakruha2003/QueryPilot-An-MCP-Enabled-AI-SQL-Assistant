import { requestGemini } from './gemini.js'

function buildRetailPrompt(preparedQuestion, mapping, outputInstructions) {
  const analytics = mapping.dashboardAdapter
  const analyticsColumns = mapping.approvedObjects.find((object) =>
    object.schema === analytics?.schema && object.name === analytics?.view
  )?.columns ?? []
  const context = {
    question: preparedQuestion.question,
    previousQuestion: preparedQuestion.previousQuestion || undefined,
    taxAvailabilityGuide: mapping.businessConcepts?.some(
      ({ name, requirement }) => name === 'tax' && requirement === 'unavailable',
    )
      ? 'Sales tax and VAT are unavailable in this mapping. If the question asks for a tax amount, including ضريبة المبيعات, return DATA_UNAVAILABLE (kind "unavailable" for JSON). Do not query, estimate, or relabel sales, returns, or any other amount as tax.'
      : undefined,
    grossSalesGuide: analytics
      ? `For eligible gross sales, sum gross in ${analytics.schema}.${analytics.view} where sale_id IS NOT NULL. If no period is specified, use the entire available dataset.`
      : undefined,
    netSalesGuide: analytics
      ? `For net sales, use SUM(gross) - SUM(returns) in ${analytics.schema}.${analytics.view} when the net_sales metric and both columns are available. Apply the requested date range to both sales and returns. Do not filter by sale_id, because that would exclude return-only rows.`
      : undefined,
    totalOrdersGuide: analytics
      ? `For eligible or total orders, use COUNT(DISTINCT sale_id) in ${analytics.schema}.${analytics.view}. Apply the requested period to the date column. For a calendar month, include its first day and exclude the first day of the following month.`
      : undefined,
    syntheticMetricVocabulary: mapping.datasetId === 'synthetic-retail-demo'
      ? {
          paidQuantity: 'Most units and highest paid quantity explicitly request a quantity ranking. For merchandise, restrict to paid, merchandise-ranking-eligible rows. Group by product_identifier and order by SUM(merchandise_units) descending. Return the product identifier and units.',
          customerIdentity: 'Synthetic Retail has no customer identity records. Questions about who bought an item require an unavailable response explaining that buyer identity is absent.',
          shippingDestination: 'The country column is the order market. A separate shipping destination or address is unavailable. If asked for a shipping destination, explain this distinction in an unavailable response.',
          postedCreditAmount: 'Posted financial credit total means the monetary amount. Sum returns across posted credit rows, including rows with null sale_id. Use the number of distinct return_id values only when the user asks how many transactions.',
          physicalRestocking: 'This dataset tracks financial credits only. Physical items returned to inventory or restocked are unavailable. A financial credit amount is not an item count.',
          profit: 'Profit after costs cannot be calculated from Synthetic Retail. Cost of goods and operating expenses are unavailable. Net sales after credits is a separate metric.',
          postedCreditTransactions: 'Posted credit transactions are mapped financial reversal invoices. Count distinct non-null return_id values in the analytics view. Do not filter by sale_id or count credit lines.',
        }
      : undefined,
    syntheticShippingGuide: mapping.datasetId === 'synthetic-retail-demo'
      ? 'Eligible gross sales across all products include paid shipping fees. With no requested date range, sum gross across the entire dataset. Apply merchandise_ranking_eligible only for merchandise rankings or explicit merchandise-only requests. For shipping fee revenue, sum gross for paid rows where product_identifier is SKU-SHIP.'
      : undefined,
    monthlySalesGuide: mapping.approvedObjects.some(({ columns }) =>
      ['date', 'gross', 'sale_id'].every((column) => columns.includes(column)),
    )
      ? "For sales grouped by calendar month, use date_trunc('month', date)::date::text AS month from the approved analytics view. Return the month key as YYYY-MM-DD text. Group and sort by month. Do not use to_char for formatting."
      : undefined,
    eligibleInvoiceLinesGuide: analyticsColumns.includes('sale_id')
      ? 'For eligible or paid sales invoice lines, use COUNT(*) where sale_id IS NOT NULL. An invoice line is a row, so do not count distinct orders.'
      : undefined,
    financialReversalAmountGuide: analyticsColumns.includes('returns')
      ? 'For the mapped financial reversal amount, use SUM(returns). Include reversal rows even if sale_id is NULL.'
      : undefined,
    financialReversalCountGuide: analyticsColumns.includes('return_id')
      ? 'For mapped reversal invoices or distinct eligible return transactions, use COUNT(DISTINCT return_id). Do not infer physical restocking or completed cash refunds.'
      : undefined,
    productRankingGuide: analytics
      ? `For top products by sales, use ${analytics.schema}.${analytics.view}. Include only rows where sale_id IS NOT NULL, product_identifier IS NOT NULL, and merchandise_ranking_eligible IS TRUE. Group by product_identifier and rank by SUM(gross) descending.`
      : undefined,
    metrics: preparedQuestion.businessMetrics.filter(
      ({ status }) => status === 'approved' || status === 'development-approved',
    ),
    views: mapping.approvedObjects.map(({ schema, name, columns }) => ({
      name: `${schema}.${name}`,
      columns,
    })),
  }

  return [
    'Convert the retail question below into one PostgreSQL SELECT statement.',
    'Use only the listed views and columns and the supplied metric definitions.',
    'Use previousQuestion only to resolve an explicit reference in the current question, such as those sales. For standalone questions, use only the current question. Use the current question language for the response.',
    'Give every calculated output column a descriptive SQL alias, such as net_sales, gross_sales, or total_orders.',
    'If the question is clear but cannot be answered from the supplied data, return DATA_UNAVAILABLE.',
    'If you need clarification to choose the metric or period, return CLARIFICATION_NEEDED.',
    'If the user asks for the best product without a ranking metric, return CLARIFICATION_NEEDED even when the period is specified.',
    ...outputInstructions,
    JSON.stringify(context),
  ].join('\n')
}

export function generateRetailSql(preparedQuestion, mapping) {
  return requestGemini(buildRetailPrompt(preparedQuestion, mapping, [
    'Return only the SQL, DATA_UNAVAILABLE, or CLARIFICATION_NEEDED, with no Markdown.',
  ]))
}

export async function generateRetailResponsePlan(preparedQuestion, mapping) {
  const answer = await requestGemini(buildRetailPrompt(preparedQuestion, mapping, [
    'Return one JSON object without Markdown. Include language as the BCP 47 tag of the question language.',
    'For SQL, return kind "query", sql as the PostgreSQL SELECT, and labels as an array of objects containing column (the exact SQL output alias) and label (its translation). Use stable English snake_case aliases in SQL.',
    'For DATA_UNAVAILABLE, return kind "unavailable" and a message explaining which information is missing, in the language of the question.',
    'For CLARIFICATION_NEEDED, return kind "clarification" and a message asking specifically for the missing detail, in the language of the question. Do not ask for a detail that the user already supplied.',
  ]))

  const plan = JSON.parse(answer)
  if (!plan || typeof plan.language !== 'string' || !plan.language.trim()) {
    throw new Error('Gemini returned an invalid retail response plan.')
  }

  if (plan.kind === 'query' && typeof plan.sql === 'string' && plan.sql.trim() &&
      Array.isArray(plan.labels) && plan.labels.every((entry) =>
        entry && typeof entry.column === 'string' && entry.column.trim() &&
        typeof entry.label === 'string' && entry.label.trim()
      )) {
    return { kind: plan.kind, language: plan.language, sql: plan.sql.trim(), labels: plan.labels }
  }

  if (['unavailable', 'clarification'].includes(plan.kind) &&
      typeof plan.message === 'string' && plan.message.trim()) {
    return { kind: plan.kind, language: plan.language, message: plan.message.trim() }
  }

  throw new Error('Gemini returned an invalid retail response plan.')
}
