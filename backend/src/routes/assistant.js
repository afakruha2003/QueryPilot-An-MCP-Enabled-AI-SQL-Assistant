import { answer } from '../controllers/assistant.js'
import { limitAssistant } from '../middleware/ai-rate-limit.js'

export function registerAssistant(router, { route, requireSession, profile }) {
  router.post('/api/retail/assistant', requireSession, limitAssistant, route((req, res) => answer(req, res, profile)))
}
