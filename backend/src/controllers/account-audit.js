import { ApiError } from '../middleware/api-error.js'
import { readAccountAudit } from '../models/account-audit.js'

export async function listAccountAudit(req, res) {
  const before = req.query.before
  if (before !== undefined && (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before) ||
      BigInt(before) > 9223372036854775807n)) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Invalid audit cursor.')
  }
  const rows = await readAccountAudit(before)
  res.json({ events: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null })
}
