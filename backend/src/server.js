import express from 'express'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireAdmin, requireSession } from './middleware/authentication.js'
import { handleError, notFound, protectApi, route } from './middleware/http.js'
import { registerAccountAudit } from './routes/account-audit.js'
import { registerAccounts } from './routes/accounts.js'
import { registerEmployees } from './routes/employees.js'
import { registerHealth } from './routes/health.js'
import { registerRetailSnapshots } from './services/retail-snapshots.js'

const app = express()
app.disable('x-powered-by')
app.use('/api', protectApi)
app.use(express.json({ limit: '16kb' }))

registerHealth(app)
registerAccounts(app)
registerEmployees(app)
registerAccountAudit(app)
await registerRetailSnapshots(app, { route, requireSession, requireAdmin })

app.use('/api', notFound)
app.use(handleError)

if (process.env.NODE_ENV === 'production') {
  const frontendDirectory = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
  app.use(express.static(frontendDirectory))
  app.get('*', (_req, res, next) => {
    res.sendFile(resolve(frontendDirectory, 'index.html'), (error) => {
      if (error) next(error)
    })
  })
}

const port = Number(process.env.PORT || 3001)
const host = process.env.API_HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
app.listen(port, host, () => console.log('QueryPilot API listening on port', port))
