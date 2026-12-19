import express from 'express'
import { create, list, remove, resetPassword } from '../controllers/employees.js'
import { requireAdmin, requireSession } from '../middleware/authentication.js'
import { ApiError } from '../middleware/api-error.js'
import { route } from '../middleware/http.js'

export function registerEmployees(app) {
  const employees = express.Router()
  employees.use(requireSession, requireAdmin)
  employees.get('/', route(list))
  employees.post('/', route(create))

  employees.param('id', (req, _res, next, id) => {
    if (!/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
      return next(new ApiError(400, 'INVALID_ACCOUNT_ID', 'Invalid employee identifier.'))
    }
    next()
  })

  employees.post('/:id/password', route(resetPassword))
  employees.delete('/:id', route(remove))
  app.use('/api/employees', employees)
}
