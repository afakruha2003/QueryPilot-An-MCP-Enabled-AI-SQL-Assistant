import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

const root = new URL('..', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\')
const onlineMapping = resolve(root, '../database/mappings/online-retail-v1.2.1-rule-candidate.json')
const syntheticMapping = resolve(root, '../database/mappings/synthetic-retail-v1.json')
const onlineUrl = process.env.MCP_TEST_DATABASE_URL
const syntheticUrl = process.env.MCP_TEST_SYNTHETIC_DATABASE_URL

test('isolated MCP profile switching, invalid activation preservation, and rollback', {
  skip: (!onlineUrl || !syntheticUrl) && 'Set both restricted local test database URLs.',
}, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'querypilot-mcp-switch-'))
  const activationFile = join(temp, 'activation.json')
  const syntheticProfile = join(temp, 'synthetic.json')
  const invalidProfile = join(temp, 'invalid.json')
  const onlineProfile = join(temp, 'online.json')
  const client = new Client({ name: 'querypilot-profile-switch-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: {
      ...getDefaultEnvironment(),
      MCP_DATABASE_URL: onlineUrl,
      MCP_DATABASE_URL_SYNTHETIC: syntheticUrl,
      MCP_MAPPING_PATH: onlineMapping,
      MCP_QUERY_TIMEOUT_MS: '3000',
      MCP_MAX_PAGE_SIZE: '50',
      MCP_MAX_RESULT_ROWS: '100',
      RETAIL_ACTIVATION_FILE: activationFile,
    },
    stderr: 'pipe',
  })
  const profile = (datasetId, version, mapping, env) => ({ datasetId, version, mcpMappingPath: mapping, mcpDatabaseUrlEnv: env })
  const sendCommand = async (action, name, requestId) => {
    await writeFile(activationFile, JSON.stringify({ action, profile: name, requestId }))
  }
  const waitForDataset = async (expected) => {
    const stop = Date.now() + 12000
    while (Date.now() < stop) {
      const value = (await client.callTool({ name: 'get_semantic_mapping', arguments: {} })).structuredContent
      if (value?.datasetId === expected) return value
      await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    }
    throw new Error(`MCP did not switch to ${expected} before the test deadline.`)
  }
  try {
    await writeFile(syntheticProfile, JSON.stringify(profile('synthetic-retail-demo', 'synthetic-retail-v1-dev', syntheticMapping, 'MCP_DATABASE_URL_SYNTHETIC')))
    await writeFile(onlineProfile, JSON.stringify(profile('online-retail-demo', '1.2.1-rule-candidate', onlineMapping, 'MCP_DATABASE_URL')))
    await writeFile(invalidProfile, JSON.stringify(profile('synthetic-retail-demo', 'invalid-v1', join(temp, 'missing.json'), 'MCP_DATABASE_URL_SYNTHETIC')))
    await client.connect(transport)
    assert.equal((await waitForDataset('online-retail-demo')).mappingVersion, '1.2.1-rule-candidate')

    await sendCommand('activate', 'synthetic.json', 'switch-synthetic-01')
    assert.equal((await waitForDataset('synthetic-retail-demo')).mappingVersion, 'synthetic-retail-v1-dev')
    await sendCommand('activate', 'invalid.json', 'reject-invalid-02')
    await new Promise((resolveWait) => setTimeout(resolveWait, 3500))
    assert.equal((await client.callTool({ name: 'get_semantic_mapping', arguments: {} })).structuredContent.datasetId, 'synthetic-retail-demo')

    await writeFile(activationFile, JSON.stringify({ action: 'rollback', requestId: 'rollback-online-03' }))
    assert.equal((await waitForDataset('online-retail-demo')).mappingVersion, '1.2.1-rule-candidate')
  } finally {
    await client.close().catch(() => {})
    await transport.close().catch(() => {})
    await rm(temp, { recursive: true, force: true })
  }
})
