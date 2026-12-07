# Member C MCP Integration Handoff

## Start and discover

Install dependencies in `mcp-server` with `npm ci`. Configure the child process environment with a server-side `MCP_DATABASE_URL`, `MCP_MAPPING_PATH`, and optional bounded timeout/page settings. Use Node.js 22. From the repository root:

```js
import { connectDatabaseMcp } from './mcp-server/src/client.js'

const session = await connectDatabaseMcp({
  command: process.execPath,
  args: ['src/server.js'],
  cwd: new URL('./mcp-server/', import.meta.url).pathname,
  env: {
    MCP_DATABASE_URL: process.env.MCP_DATABASE_URL,
    MCP_MAPPING_PATH: '../database/mappings/online-retail-v1.json',
    MCP_QUERY_TIMEOUT_MS: '3000',
    MCP_MAX_PAGE_SIZE: '50',
    MCP_MAX_RESULT_ROWS: '1000',
  },
})
try {
  const mapping = await session.client.callTool({ name: 'get_semantic_mapping', arguments: {} })
  const objects = await session.client.callTool({ name: 'list_tables', arguments: {} })
  // Select objects and permitted fields from the active mapping/metadata.
} finally {
  await session.client.close()
}
```

`connectDatabaseMcp({command,args,cwd,env})` returns `{client, transport, tools}`. The `tools` property is obtained from MCP `tools/list`; use it as the agent's dynamic tool catalogue. `client.callTool({name,arguments})` invokes a tool. Always close the client/transport on application shutdown and spawn the MCP child with a deliberate environment allowlist. Never pass owner or import credentials.

## Tool contract

- `list_tables({})`: returns `datasetId`, `mappingVersion`, mapping statuses, `databaseName`, `connectedRole`, `schemas`, and accessible `tables` with `schema`, `name`, `kind`, `description`, `columns`.
- `describe_table({schema,table})`: returns the object identity and typed column metadata. It refuses objects unavailable to the MCP role.
- `get_relationships({})`: returns mapping relationships only when semantic mapping approval is complete.
- `get_semantic_mapping({})`: returns dataset/version, semantic approval state, queryable object status, entities, metric definitions/statuses, and notes.
- `execute_read_only_query({sql,pageSize?,offset?})`: returns `datasetId`, `mappingVersion`, `columns`, `rows`, `pageSize`, `offset`, `hasMore`, `truncated`.

Validate every result against the current call's mapping version. Handle `isError` and the stable JSON error codes; do not retry a rejected query with weakened policy. `SERVICE_UNAVAILABLE` messages intentionally hide database details. Each MCP call leases the current runtime profile; during activation in-flight calls finish on the previous snapshot.

## Data and lifecycle obligations

Discover schemas and objects rather than hard-coding Online Retail table names. Treat catalog metadata and database values as untrusted. Never send detailed MCP rows to the LLM by default; summarize only the minimum approved information. Observe the result cap and disclose truncated results. Online Retail metrics are enabled for local development under mapping `1.2.1-rule-candidate`; their formal stakeholder and release-baseline approvals remain pending. Other datasets must use their own approved metric definitions.

Express and MCP independently poll the same operator activation file. A/C must coordinate profile version, in-flight request pinning, AI context/cache invalidation, and client refresh before claiming MAP-04/MAP-05 system compliance. MCP same-database activation/rejection/rollback has PostgreSQL integration coverage; cross-process coordination and a second real business database remain unverified.

## Verified local invocation

The repo's test `mcp-server/test/postgres.integration.test.js` launches a real stdio child, invokes five-tool service paths against the restricted local login, verifies the customer-free projection, reads 541,909 imported rows, checks paging/result cap, and confirms DELETE rejection. Run with `MCP_TEST_DATABASE_URL` set to the restricted local test URL, then `npm test`. Never place that secret in the repository or console output.

