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

Express and MCP independently poll the same operator activation file. An isolated MCP process was switched from Online Retail to the synthetic dataset, retained the active mapping after a failed candidate, and rolled back to the previous Online Retail mapping. This verifies MCP process-local activation/rollback only. A/C must coordinate cross-process profile state, in-flight work, AI context/cache invalidation, and client refresh before claiming MAP-04/MAP-05 system compliance. The alternate schema is synthetic test data, not a second real retailer database.

## Verified local invocation

The tests `mcp-server/test/postgres.integration.test.js`, `mcp-server/test/phase4_2-postgres.integration.test.js`, and `mcp-server/test/synthetic-retail.integration.test.js` launch real stdio children. They cover all five tools, exact metrics, approved-view discovery, mapping metadata, filters, paging, and write rejection. Create the isolated second schema by running `node database/setup-synthetic-retail-v1.mjs` from the repository root; it creates/updates only `querypilot_retail_synthetic` on the existing PostgreSQL instance.

Set `MCP_TEST_DATABASE_URL` to the restricted Online Retail MCP login and `MCP_TEST_SYNTHETIC_DATABASE_URL` to the same login targeting `querypilot_retail_synthetic`. Do not print either value. Run `npm test` from `mcp-server`. To verify the 50-case AC-02 reference fixture, run `node scripts/verify-ac02-references.js` with both URLs configured; it verifies 28 answerable queries in read-only transactions through the MCP SQL validator, but does not score an AI Agent. `node scripts/phase6-benchmark.js` runs a 5-client workload (100 mixed requests per dataset plus a 25-request single-user baseline). Failed requests remain in latency percentiles and error counts.

