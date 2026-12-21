import { fileURLToPath } from 'node:url'
import { connectDatabaseMcp } from '../../../mcp-server/src/client.js'
import { isMappingApproved, loadMapping } from '../../../mcp-server/src/mapping.js'
import { ApiError } from '../middleware/api-error.js'
import { executeAssistantQuery, prepareAssistantQuestion } from '../services/assistant/assistant.js'
import { generateRetailResponsePlan } from '../services/assistant/query-planner.js'

const mcpDirectory = fileURLToPath(new URL('../../../mcp-server/', import.meta.url))

export async function answer(req, res, profile) {
  const question = typeof req.body?.question === 'string'
    ? req.body.question.trim()
    : ''

  const previousQuestion = typeof req.body?.previousQuestion === 'string'
    ? req.body.previousQuestion.trim()
    : ''

  if (previousQuestion.length > 1000) {
    throw new ApiError(400, 'INVALID_QUESTION', 'Previous question must be at most 1,000 characters.')
  }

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
    const plan = await generateRetailResponsePlan({ ...prepared, previousQuestion }, mapping)

    if (plan.kind !== 'query') {
      return res.json({
        type: 'clarification',
        message: plan.message,
        language: plan.language,
      })
    }

    const result = await executeAssistantQuery(prepared, plan.sql, client)
    res.json({
      type: 'result',
      language: plan.language,
      labels: plan.labels.filter(({ column }) => result.columns.includes(column)),
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated || result.hasMore,
    })
  } finally {
    await client.close().catch(() => {})
  }
}
