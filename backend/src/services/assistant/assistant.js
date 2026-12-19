export async function prepareAssistantQuestion(question, mcpClient) {
  const result = await mcpClient.callTool({
    name: 'get_semantic_mapping',
    arguments: {},
  })

  if (result.isError || !result.structuredContent) {
    throw new Error('The retail mapping is unavailable.')
  }

  const { datasetId, mappingVersion, businessMetrics } = result.structuredContent

  return { question, datasetId, mappingVersion, businessMetrics }
}

export async function executeAssistantQuery(preparedQuestion, sql, mcpClient) {
  const result = await mcpClient.callTool({
    name: 'execute_read_only_query',
    arguments: { sql },
  })

    if (result.isError || !result.structuredContent) {
    const text = result.content?.find((item) => item.type === 'text')?.text
    let code = 'MCP_QUERY_FAILED'

    if (text) {
      try {
        const reportedCode = JSON.parse(text).error?.code
        if (['QUERY_REJECTED', 'QUERY_CANCELLED', 'NOT_APPROVED', 'SERVICE_UNAVAILABLE'].includes(reportedCode)) {
          code = reportedCode
        }
      } catch {
        // Keep the generic code when the tool returns an unexpected format.
      }
    }

    const error = new Error('The retail query could not be completed.')
    error.code = code
    throw error
  }

  const data = result.structuredContent

  if (data.datasetId !== preparedQuestion.datasetId ||
      data.mappingVersion !== preparedQuestion.mappingVersion) {
    throw new Error('The retail configuration changed. Please ask again.')
  }

  return data
}

export async function answerAssistantQuestion(question, mcpClient, generateSql) {
  const preparedQuestion = await prepareAssistantQuestion(question, mcpClient)
  const sql = await generateSql(preparedQuestion)
  return executeAssistantQuery(preparedQuestion, sql, mcpClient)
}
