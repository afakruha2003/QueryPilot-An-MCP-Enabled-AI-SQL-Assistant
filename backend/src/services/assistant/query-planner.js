import { requestGemini } from './gemini.js'

export async function generateRetailSql(preparedQuestion, mapping) {
    const analytics = mapping.dashboardAdapter
    const context = {
    question: preparedQuestion.question,
    grossSalesGuide: analytics
      ? `For eligible gross sales, sum gross in ${analytics.schema}.${analytics.view} where sale_id IS NOT NULL. If no period is specified, use the entire available dataset.`
      : undefined,
    netSalesGuide: analytics
      ? `For net sales, use SUM(gross) - SUM(returns) in ${analytics.schema}.${analytics.view} when the net_sales metric and both columns are available. Apply the requested date range to both sales and returns. Do not filter by sale_id, because that would exclude return-only rows.`
      : undefined,
    totalOrdersGuide: analytics
      ? `For eligible or total orders, use COUNT(DISTINCT sale_id) in ${analytics.schema}.${analytics.view}. Apply the requested period to the date column. For a calendar month, include its first day and exclude the first day of the following month.`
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

  return requestGemini([
    'Convert the retail question below into one PostgreSQL SELECT statement.',
    'Use only the listed views and columns and the supplied metric definitions.',
    'Give every calculated output column a descriptive SQL alias, such as net_sales, gross_sales, or total_orders.',
    'If the question is clear but cannot be answered from the supplied data, return DATA_UNAVAILABLE.',
    'If you need clarification to choose the metric or period, return CLARIFICATION_NEEDED.',
    'Return only the SQL, DATA_UNAVAILABLE, or CLARIFICATION_NEEDED, with no Markdown.',
    JSON.stringify(context),
  ].join('\n'))
}
