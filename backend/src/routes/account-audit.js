import { listAccountAudit } from '../controllers/account-audit.js'
import { requireAdmin, requireSession } from '../middleware/authentication.js'
import { route } from '../middleware/http.js'

export function registerAccountAudit(app) {
  app.get('/api/audit', requireSession, requireAdmin, route(listAccountAudit))
}
