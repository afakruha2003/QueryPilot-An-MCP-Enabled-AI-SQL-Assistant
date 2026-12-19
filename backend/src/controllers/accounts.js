import { cookieName, cookieOptions } from '../config/http.js'
import { changePassword, signIn, signOut } from '../services/accounts.js'
import { sessionHash } from '../services/session-tokens.js'

export async function login(req, res) {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : ''
  const password = req.body?.password
  const { user, token } = await signIn(username, password, sessionHash(req))
  res.cookie(cookieName, token, cookieOptions).json({ user })
}

export function currentAccount(req, res) {
  res.json({ user: req.account })
}

export async function logout(req, res) {
  await signOut(sessionHash(req))
  res.clearCookie(cookieName, cookieOptions).status(204).end()
}

export async function updatePassword(req, res) {
  const { currentPassword, newPassword } = req.body || {}
  await changePassword(req.account, currentPassword, newPassword)
  res.clearCookie(cookieName, cookieOptions).status(204).end()
}
