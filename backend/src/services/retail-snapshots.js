import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import express from 'express'
import { registerRetail } from '../routes/retail.js'
import { registerRetailForms } from '../routes/retail-forms.js'
import { registerDashboard } from '../routes/dashboard.js'
import { registerAssistant } from '../routes/assistant.js'
import { invalidateDashboardCache } from './dashboard.js'

async function buildSnapshot(profile, middleware, strict) {
  const router = express.Router()
  const resources = []
  let references = 0
  let retiring = false

  function dispose() {
    return Promise.allSettled(resources.map((resource) => resource.end()))
  }

  try {
    const retail = await registerRetail(router, { ...middleware, profile })
    if (retail) resources.push(retail.retailPool)
    if (strict && !retail) throw new Error('Browse configuration did not validate')
    const dashboard = await registerDashboard(router, { ...middleware, profile, retail })
    const forms = await registerRetailForms(router, {
      ...middleware, profile, dataset: retail?.dataset,
      onSaved: () => invalidateDashboardCache(dashboard),
    })
    if (forms) resources.push(forms.pool)
    if (strict && profile.formsPath && !forms) throw new Error('Configured forms did not validate')
    registerAssistant(router, { ...middleware, profile })
    if (strict && profile.analyticsPath && !dashboard) throw new Error('Configured analytics did not validate')
    if (strict && (profile.datasetId !== retail.dataset.id || profile.version !== retail.dataset.version)) {
      throw new Error('Requested identity does not match the browse configuration')
    }
    return {
      profile: retail ? { ...profile, datasetId: retail.dataset.id, version: retail.dataset.version } : profile,
      generation: randomUUID(),
      handle(req, res, next) {
        references += 1
        let released = false
        function release() {
          if (released) return
          released = true
          references -= 1
          if (retiring && references === 0) void dispose()
        }
        res.once('finish', release)
        res.once('close', release)
        router(req, res, next)
      },
      retire() {
        retiring = true
        if (references === 0) void dispose()
      },
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

function environmentProfile() {
  return {
    browsePath: process.env.RETAIL_BROWSE_CONFIG,
    formsPath: process.env.RETAIL_FORMS_CONFIG,
    analyticsPath: process.env.RETAIL_ANALYTICS_CONFIG,
    readUrl: process.env.RETAIL_READ_DATABASE_URL,
    writeUrl: process.env.RETAIL_WRITE_DATABASE_URL,
  }
}

async function readProfile(commandFile, filename) {
  if (typeof filename !== 'string' || !filename || filename.length > 1024) throw new Error('Invalid profile path')
  const path = resolve(dirname(commandFile), filename)
  const profile = JSON.parse(await readFile(path, 'utf8'))
  const absolute = (value) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 1024) throw new Error('Invalid mapping path')
    return resolve(dirname(path), value)
  }
  const databaseUrl = (reference, scope) => {
    const allowed = scope === 'read' ? /^RETAIL_READ_DATABASE_URL(?:_[A-Z0-9_]+)?$/ : /^RETAIL_WRITE_DATABASE_URL(?:_[A-Z0-9_]+)?$/
    if (typeof reference !== 'string' || !allowed.test(reference) || !process.env[reference]) {
      throw new Error('Unconfigured database credentials')
    }
    return process.env[reference]
  }
  return {
    datasetId: profile.datasetId,
    version: profile.version,
    browsePath: absolute(profile.browsePath),
    mcpMappingPath: profile.mcpMappingPath === undefined
      ? undefined
      : absolute(profile.mcpMappingPath),
    mcpDatabaseUrl: typeof profile.mcpDatabaseUrlEnv === 'string' &&
      /^MCP_DATABASE_URL(?:_[A-Z0-9_]+)?$/.test(profile.mcpDatabaseUrlEnv)
      ? process.env[profile.mcpDatabaseUrlEnv]
      : undefined,
    readUrl: databaseUrl(profile.readUrlEnv, 'read'),
    formsPath: profile.formsPath === undefined ? undefined : absolute(profile.formsPath),
    writeUrl: profile.formsPath === undefined ? undefined : databaseUrl(profile.writeUrlEnv, 'write'),
    analyticsPath: profile.analyticsPath === undefined ? undefined : absolute(profile.analyticsPath),
  }
}

export async function registerRetailSnapshots(app, middleware) {
  let active = await buildSnapshot(environmentProfile(), middleware, false)
  let previous = null
  const commandFile = process.env.RETAIL_ACTIVATION_FILE
  const seenIdentities = new Set()
  if (active.profile.datasetId) {
    seenIdentities.add(JSON.stringify([active.profile.datasetId, active.profile.version]))
  }
  let lastCommand
  let checking = false

  async function applyCommand() {
    if (!commandFile || checking) return
    checking = true
    try {
      let contents
      try {
        contents = await readFile(commandFile, 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') return
        throw error
      }
      if (contents === lastCommand) return
      lastCommand = contents
      const command = JSON.parse(contents)
      if (typeof command.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(command.requestId)) {
        throw new Error('Invalid activation request ID')
      }
      let profile
      if (command.action === 'activate') {
        profile = await readProfile(commandFile, command.profile)
        const identity = JSON.stringify([profile.datasetId, profile.version])
        if (seenIdentities.has(identity)) throw new Error('Dataset version already used. Use rollback or a new version.')
      } else if (command.action === 'rollback' && previous) {
        profile = previous
      } else {
        throw new Error('No approved rollback target or invalid action')
      }
      const next = await buildSnapshot(profile, middleware, true)
      const old = active
      active = next
      previous = old.profile.datasetId ? old.profile : null
      seenIdentities.add(JSON.stringify([profile.datasetId, profile.version]))
      old.retire()
      console.log('Retail configuration applied', command.requestId, profile.datasetId, profile.version)
    } catch (error) {
      console.error('Retail activation was rejected. The current configuration remains active.', error.code || error.name)
    } finally {
      checking = false
    }
  }

  await applyCommand()
  if (commandFile) setInterval(applyCommand, 3000).unref()

  // This endpoint exposes an opaque generation only and does not renew a login session.
  app.get('/api/retail/generation', (_req, res) => res.json({ generation: active.generation }))
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/retail/')) return next()
    active.handle(req, res, next)
  })
}
