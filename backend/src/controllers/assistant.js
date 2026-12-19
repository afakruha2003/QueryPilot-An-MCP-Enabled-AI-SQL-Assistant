import { fileURLToPath } from 'node:url'
import { connectDatabaseMcp } from '../../../mcp-server/src/client.js'
import { isMappingApproved, loadMapping } from '../../../mcp-server/src/mapping.js'
import { ApiError } from '../middleware/api-error.js'
import { executeAssistantQuery, prepareAssistantQuestion } from '../services/assistant/assistant.js'
import { generateRetailSql } from '../services/assistant/query-planner.js'

const mcpDirectory = fileURLToPath(new URL('../../../mcp-server/', import.meta.url))

export async function answer(req, res, profile) {
  const question = typeof req.body?.question === 'string'
    ? req.body.question.trim()
    : ''

  if (!question || question.length > 1000) {
    throw new ApiError(400, 'INVALID_QUESTION', 'Enter a question of up to 1,000 characters.')
  }

  if (!profile.mcpMappingPath || !profile.mcpDatabaseUrl || !process.env.GEMINI_API_KEY) {
    throw new ApiError(503, 'ASSISTANT_UNAVAILABLE', 'The assistant is not configured for this dataset.')
  }

  const mapping = await loadMapping(profile.mcpMappingPath)
  if (!isMappingApproved(mapping) ||
      mapping.datasetId !== profile.datasetId ||
      mapping.version !== profile.version) {
    throw new ApiError(503, 'ASSISTANT_UNAVAILABLE', 'The assistant mapping is unavailable.')
  }

  const { client } = await connectDatabaseMcp({
    command: process.execPath,
    args: ['src/server.js'],
    cwd: mcpDirectory,
    env: {
      MCP_DATABASE_URL: profile.mcpDatabaseUrl,
      MCP_MAPPING_PATH: profile.mcpMappingPath,
      MCP_QUERY_TIMEOUT_MS: process.env.MCP_QUERY_TIMEOUT_MS || '3000',
      RETAIL_ACTIVATION_FILE: '',
    },
  })

  try {
    const prepared = await prepareAssistantQuestion(question, client)
    const sql = await generateRetailSql(prepared, mapping)

    if (sql === 'DATA_UNAVAILABLE') {
      return res.json({
        type: 'clarification',
        message: 'The current retail dataset does not contain the information needed to answer this question.',
      })
    }

    if (sql === 'CLARIFICATION_NEEDED') {
      return res.json({
        type: 'clarification',
        message: 'Please clarify which retail metric or period you mean.',
      })
    }

    const result = await executeAssistantQuery(prepared, sql, client)
    res.json({
      type: 'result',
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated || result.hasMore,
    })
  } finally {
    await client.close().catch(() => {})
  }
}
