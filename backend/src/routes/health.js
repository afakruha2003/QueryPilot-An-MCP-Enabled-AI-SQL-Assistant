import { health } from '../controllers/health.js'
import { route } from '../middleware/http.js'

export function registerHealth(app) {
  app.get('/api/health', route(health))
}
