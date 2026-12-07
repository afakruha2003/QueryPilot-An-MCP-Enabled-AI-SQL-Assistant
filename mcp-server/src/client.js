import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio'

/** Start the database MCP process and discover its tools for Member C's agent adapter. */
export async function connectDatabaseMcp({ command, args = [], cwd, env = {} }) {
  if (typeof command !== 'string' || command.length === 0) throw new Error('MCP server command is required.')
  const client = new Client({ name: 'querypilot-agent-adapter', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command,
    args,
    cwd,
    env: { ...getDefaultEnvironment(), ...env },
    stderr: 'inherit',
    maxBufferSize: 4 * 1024 * 1024,
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    return { client, transport, tools }
  } catch (error) {
    await transport.close().catch(() => {})
    throw error
  }
}
