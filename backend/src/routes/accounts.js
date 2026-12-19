import { currentAccount, login, logout, updatePassword } from '../controllers/accounts.js'
import { limitAuthentication, requireSession } from '../middleware/authentication.js'
import { route } from '../middleware/http.js'
import { registerRecovery } from './recovery.js'

export function registerAccounts(app) {
  registerRecovery(app)
  app.post('/api/auth/login', limitAuthentication, route(login))
  app.get('/api/auth/me', requireSession, currentAccount)
  app.post('/api/auth/logout', route(logout))
  app.post('/api/auth/password', requireSession, route(updatePassword))
}
