import { dashboard, dashboardPdf, options } from '../controllers/dashboard.js'
import { loadDashboard } from '../services/dashboard.js'

export async function registerDashboard(app, { retail, route, requireSession, profile }) {
  const activeDashboard = await loadDashboard(retail, profile)
  app.get('/api/retail/dashboard/options', requireSession, route((req, res) => options(req, res, activeDashboard)))
  app.get('/api/retail/dashboard', requireSession, route((req, res) => dashboard(req, res, activeDashboard)))
  app.get('/api/retail/dashboard.pdf', requireSession, route((req, res) => dashboardPdf(req, res, activeDashboard)))
  return activeDashboard
}
