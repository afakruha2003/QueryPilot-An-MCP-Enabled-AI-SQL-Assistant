import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import dotenv from '../mcp-server/node_modules/dotenv/lib/main.js'

const directory = dirname(fileURLToPath(import.meta.url))
const require = createRequire(resolve(directory, '../mcp-server/package.json'))
const { Client } = require('pg')
const rootEnv = dotenv.parse(await readFile(resolve(directory, '../.env'), 'utf8'))
const connectionString = rootEnv.DATABASE_URL
if (!connectionString) throw new Error('The local development database URL is not configured.')

const databaseName = 'querypilot_retail_synthetic'
const adminUrl = new URL(connectionString)
if (!['127.0.0.1', 'localhost', '::1'].includes(adminUrl.hostname)) {
  throw new Error('Synthetic setup is restricted to loopback PostgreSQL.')
}
adminUrl.pathname = '/postgres'
adminUrl.search = ''
const admin = new Client({ connectionString: adminUrl.toString(), application_name: 'querypilot-synthetic-fixture-setup' })
await admin.connect()
try {
  const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
  if (!existing.rowCount) await admin.query(`CREATE DATABASE ${databaseName}`)
} finally {
  await admin.end()
}

const targetUrl = new URL(connectionString)
targetUrl.pathname = `/${databaseName}`
targetUrl.search = ''
const database = new Client({ connectionString: targetUrl.toString(), application_name: 'querypilot-synthetic-fixture-setup' })
await database.connect()
try {
  for (const filename of ['schema/synthetic-retail-v1.sql', 'seed/synthetic-retail-v1.sql']) {
    await database.query(await readFile(resolve(directory, filename), 'utf8'))
  }
} finally {
  await database.end()
}
console.log(`Synthetic retail fixture is ready in ${databaseName} on local PostgreSQL port ${adminUrl.port || '5432'}.`)
