import dotenv from 'dotenv'
import { dirname, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { loadMapping } from './mapping.js'
import { createDatabase } from './database.js'
import { createMcpServer } from './tools.js'
import { createProfileRuntime } from './runtime.js'

const moduleDirectory = dirname(fileURLToPath(import.meta.url))
const componentDirectory = resolve(moduleDirectory, '..')
dotenv.config({ path: resolve(componentDirectory, '.env') })
const mappingPath = resolve(componentDirectory, process.env.MCP_MAPPING_PATH || '../database/mappings/online-retail-v1.json')
const integerSetting = (name, fallback, min, max) => {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name])
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} is outside its allowed range.`)
  return value
}

async function main() {
  const queryTimeoutMs = integerSetting('MCP_QUERY_TIMEOUT_MS', 3000, 250, 30000)
  const maxPageSize = integerSetting('MCP_MAX_PAGE_SIZE', 50, 1, 50)
  const maxResultRows = integerSetting('MCP_MAX_RESULT_ROWS', 1000, maxPageSize, 10000)
  const buildSnapshot = async (profile) => {
    const mapping = await loadMapping(profile.mappingPath)
    if (mapping.datasetId !== profile.datasetId || mapping.version !== profile.version) {
      throw new Error('Mapping dataset and version must match the selected database profile.')
    }
    const database = createDatabase({ connectionString: profile.connectionString, queryTimeoutMs, mapping })
    try {
      if (profile.connectionString && !database) throw new Error('Profile database credentials are unavailable.')
      await database?.validateRuntimeProfile()
      await database?.validateApprovedMapping()
      return { profile, mapping, database }
    } catch (error) {
      await database?.pool.end().catch(() => {})
      throw error
    }
  }
  const initialMapping = await loadMapping(mappingPath)
  const initialProfile = {
    datasetId: initialMapping.datasetId,
    version: initialMapping.version,
    mappingPath,
    connectionString: process.env.MCP_DATABASE_URL,
  }
  const initialSnapshot = await buildSnapshot(initialProfile)
  const runtime = createProfileRuntime(initialSnapshot, buildSnapshot)
  const serverFactory = () => createMcpServer({ runtime, maxPageSize, maxResultRows })
  const handle = serveStdio(serverFactory, {
    onerror: (error) => console.error('MCP protocol error:', error?.name || 'Error'),
  })

  const activationFile = process.env.RETAIL_ACTIVATION_FILE
  let lastCommand
  let checking = false
  async function applyActivationCommand() {
    if (!activationFile || checking) return
    checking = true
    try {
      let content
      try { content = await readFile(activationFile, 'utf8') } catch (error) {
        if (error.code === 'ENOENT') return
        throw error
      }
      if (content === lastCommand) return
      lastCommand = content
      const command = JSON.parse(content)
      if (typeof command.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(command.requestId)) {
        throw new Error('Invalid activation request ID.')
      }
      if (command.action === 'rollback') {
        const active = await runtime.rollback()
        console.log('MCP configuration rolled back', command.requestId, active.datasetId, active.version)
        return
      }
      if (command.action !== 'activate' || typeof command.profile !== 'string' ||
          !command.profile || command.profile.length > 1024) throw new Error('Invalid MCP profile activation command.')
      const profileFile = resolve(dirname(activationFile), command.profile)
      const candidate = JSON.parse(await readFile(profileFile, 'utf8'))
      if (typeof candidate.datasetId !== 'string' || typeof candidate.version !== 'string' ||
          typeof candidate.mcpMappingPath !== 'string' || candidate.mcpMappingPath.length > 1024 ||
          typeof candidate.mcpDatabaseUrlEnv !== 'string' ||
          !/^MCP_DATABASE_URL(?:_[A-Z0-9_]+)?$/.test(candidate.mcpDatabaseUrlEnv) ||
          !process.env[candidate.mcpDatabaseUrlEnv]) {
        throw new Error('Profile must configure an MCP mapping and restricted MCP database credential.')
      }
      const profile = {
        datasetId: candidate.datasetId,
        version: candidate.version,
        mappingPath: resolve(dirname(profileFile), candidate.mcpMappingPath),
        connectionString: process.env[candidate.mcpDatabaseUrlEnv],
      }
      const active = await runtime.activate(profile)
      console.log('MCP configuration applied', command.requestId, active.datasetId, active.version)
    } catch (error) {
      console.error('MCP configuration rejected; previous snapshot remains active.', error.code || error.name)
    } finally {
      checking = false
    }
  }
  await applyActivationCommand()
  const activationTimer = activationFile ? setInterval(applyActivationCommand, 3000).unref() : null

  const close = async () => {
    if (activationTimer) clearInterval(activationTimer)
    await handle.close().catch(() => {})
    await runtime.close()
  }
  process.once('SIGINT', () => { void close().finally(() => process.exit(0)) })
  process.once('SIGTERM', () => { void close().finally(() => process.exit(0)) })
}

main().catch((error) => {
  console.error('MCP server startup failed:', error?.message || error?.name || 'Error')
  process.exitCode = 1
})
