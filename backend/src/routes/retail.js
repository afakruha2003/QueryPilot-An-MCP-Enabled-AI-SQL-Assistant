import { records, recordsCsv } from '../controllers/retail.js'
import { ApiError } from '../middleware/api-error.js'
import { loadRetail, unavailable } from '../services/retail.js'

export async function registerRetail(app, { route, requireSession, profile }) {
  const retail = await loadRetail(profile)
  function activeRetail(req, _res, next) {
    if (!retail) return next(unavailable())
    if ((req.query.dataset !== undefined && req.query.dataset !== retail.dataset.id) ||
        (req.query.version !== undefined && req.query.version !== retail.dataset.version)) {
      return next(new ApiError(409, 'RETAIL_CONFIGURATION_CHANGED', 'The retail dataset changed. Refresh the page.'))
    }
    next()
  }

  app.get('/api/retail/records', requireSession, activeRetail, route((req, res) => records(req, res, retail)))
  app.get('/api/retail/records.csv', requireSession, activeRetail, route((req, res) => recordsCsv(req, res, retail)))
  return retail
}
