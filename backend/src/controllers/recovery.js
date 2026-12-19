import { cookieName, cookieOptions, origin } from '../config/http.js'
import { recoveryMailEnabled, resetRecoveredPassword, sendLink } from '../services/recovery.js'

const genericMessage = 'If the address is registered for administrator recovery, a reset link will be sent.'
let pendingDeliveries = 0

export function requestRecovery(req, res) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  res.status(202).json({ message: genericMessage })
  if (!recoveryMailEnabled || pendingDeliveries >= 20) return
  pendingDeliveries += 1
  void sendLink(email, origin)
    .catch(() => console.error('Administrator recovery delivery failed', req.referenceId))
    .finally(() => { pendingDeliveries -= 1 })
}

export async function resetRecovery(req, res) {
  const { token, password } = req.body || {}
  await resetRecoveredPassword(token, password)
  res.clearCookie(cookieName, cookieOptions).status(204).end()
}
