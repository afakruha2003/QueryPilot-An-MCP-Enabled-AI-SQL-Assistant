import { requestRecovery, resetRecovery } from '../controllers/recovery.js'
import { limitAuthentication } from '../middleware/authentication.js'
import { route } from '../middleware/http.js'

export function registerRecovery(app) {
  app.post('/api/auth/recovery', limitAuthentication, requestRecovery)
  app.post('/api/auth/recovery/reset', limitAuthentication, route(resetRecovery))
}
