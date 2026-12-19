import { createHash } from 'node:crypto'
import { cookieName } from '../config/http.js'

export const hashToken = (token) => createHash('sha256').update(token).digest('hex')

export function sessionHash(req) {
  const cookie = req.headers.cookie?.split(';').map((entry) => entry.trim())
    .find((entry) => entry.startsWith(cookieName + '='))
  const token = cookie?.slice(cookieName.length + 1)
  return /^[a-f0-9]{64}$/.test(token || '') ? hashToken(token) : null
}
