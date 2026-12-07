import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const mappingPath = resolve(root, '../database/mappings/online-retail-v1.json')
const candidateMappingPath = resolve(root, '../database/mappings/online-retail-v1.1.0-rule-candidate.json')

test('stdio server discovers the five stable tool contracts and reports draft status', async () => {
  const client = new Client({ name: 'querypilot-contract-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: { ...getDefaultEnvironment(), MCP_MAPPING_PATH: mappingPath, MCP_DATABASE_URL: '' },
    stderr: 'pipe',
  })
  await client.connect(transport)
  try {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'describe_table',
      'execute_read_only_query',
      'get_relationships',
      'get_semantic_mapping',
      'list_tables',
    ])
    const mapping = await client.callTool({ name: 'get_semantic_mapping', arguments: {} })
    assert.equal(mapping.structuredContent.approvalStatus, 'draft')
    assert.equal(mapping.structuredContent.queryableObjectsStatus, 'approved')
    assert.equal(mapping.structuredContent.businessMetrics.every((metric) => metric.definition === null), true)
    const tables = await client.callTool({ name: 'list_tables', arguments: {} })
    assert.equal(tables.isError, true)
    const query = await client.callTool({
      name: 'execute_read_only_query',
      arguments: { sql: 'SELECT 1' },
    })
    assert.equal(query.isError, true)
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})

test('semantic mapping tool exposes candidate rules and formal approval status', async () => {
  const client = new Client({ name: 'querypilot-candidate-contract-test', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: root,
    env: { ...getDefaultEnvironment(), MCP_MAPPING_PATH: candidateMappingPath, MCP_DATABASE_URL: '' },
    stderr: 'pipe',
  })
  await client.connect(transport)
  try {
    const result = await client.callTool({ name: 'get_semantic_mapping', arguments: {} })
    const mapping = result.structuredContent
    assert.equal(mapping.mappingVersion, '1.1.0-rule-candidate')
    assert.equal(mapping.approvalStatus, 'development-approved')
    assert.equal(mapping.decisionState.formalStakeholderApproval, 'pending')
    assert.equal(mapping.currency.code, 'GBP')
    assert.equal(mapping.timestampSemantics.timezoneConversionApplied, false)
    assert.equal(mapping.businessMetrics.find(({ name }) => name === 'returns').status, 'unavailable')
    assert.equal(mapping.supportedFilters.length, 3)
    assert.equal(mapping.productRankings.length, 2)
  } finally {
    await client.close()
    await transport.close().catch(() => {})
  }
})
