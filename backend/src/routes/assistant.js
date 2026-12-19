import { answer } from '../controllers/assistant.js'

export function registerAssistant(router, { route, requireSession, profile }) {
  router.post('/api/retail/assistant', requireSession, route((req, res) => answer(req, res, profile)))
}
