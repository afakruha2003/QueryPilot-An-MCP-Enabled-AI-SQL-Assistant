import { queryDashboard, queryFilterOptions, reportPdf } from '../services/dashboard.js'

export async function options(req, res, activeDashboard) {
  res.json(await queryFilterOptions(activeDashboard, req.query))
}

export async function dashboard(req, res, activeDashboard) {
  res.json(await queryDashboard(activeDashboard, req.query))
}

export async function dashboardPdf(req, res, activeDashboard) {
  const result = await queryDashboard(activeDashboard, req.query)
  const pdf = await reportPdf(result)
  res.attachment('dashboard-' + result.dataset.id + '.pdf').type('application/pdf').send(pdf)
}
