import express from 'express'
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

const port = Number(process.env.PORT || 3001)
app.listen(port, process.env.API_HOST || '127.0.0.1', () => console.log('QueryPilot API listening on port', port))
