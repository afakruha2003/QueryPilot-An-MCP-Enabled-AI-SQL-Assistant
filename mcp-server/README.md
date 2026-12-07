# QueryPilot Database MCP

The MCP Server is a standalone, stdio-based PostgreSQL read service. It discovers only objects allowed by a validated dataset mapping and never provides a write tool. The Online Retail mapping `1.2.1-rule-candidate` is approved for local development only; formal stakeholder and release-baseline approval remain pending.

## Local services

- PostgreSQL: `127.0.0.1:5433`
- Retail database: `querypilot_retail`
- Backend API: `http://127.0.0.1:3001`
- Frontend: `http://127.0.0.1:5173`
- Node.js: 22 or later

Install and run from this directory:

```powershell
npm ci
Copy-Item .env.example .env
npm test
npm start
```

Set `MCP_DATABASE_URL` to the dedicated restricted MCP login and `MCP_MAPPING_PATH` to an approved mapping. Keep credentials in ignored local configuration or a secret manager. Never pass owner, import, or form-writer credentials to the MCP process.

## Security boundary

The MCP login inherits `querypilot_mcp_readonly`. It has `SELECT` access to approved projections, uses read-only transactions, and is subject to result limits and a 3,000 ms statement timeout. The AST SQL policy rejects writes, DDL, multiple statements, data-modifying CTEs, unsafe functions, and objects outside the mapping allowlist. Query results and database values are untrusted input.

Admin Forms use a separate Backend-only `RETAIL_WRITE_DATABASE_URL`. MCP and the AI Agent must never receive it. Admin form operations do not pass through MCP. The operational product catalog is exposed through the existing read-only product-label projection; historical product descriptions remain unchanged.

## MCP tools

| Tool | Input | Output |
|---|---|---|
| `list_tables` | `{}` | Active dataset/version and allowlisted schemas, objects, and columns |
| `describe_table` | `{schema, table}` | Typed metadata for an allowed object |
| `get_relationships` | `{}` | Relationships from the active approved mapping |
| `get_semantic_mapping` | `{}` | Mapping version, approval states, concepts, filters, and metric definitions/status |
| `execute_read_only_query` | `{sql, pageSize?, offset?}` | Validated result page with columns, rows, mapping identity, and truncation indicators |

Every result identifies the active dataset and mapping version. Clients must reject stale results, respect `hasMore`/`truncated`, handle stable error codes, and never retry rejected SQL with weaker validation. `SERVICE_UNAVAILABLE` intentionally hides database details.

## Mapping activation

The technical operator maintains versioned mappings, profiles, and the `RETAIL_ACTIVATION_FILE`. The Backend and MCP processes validate a candidate independently. Within each process, activation is atomic and in-flight calls retain their previous snapshot. MCP rollback revalidates the previous profile. There is no cross-process handshake or automatic Agent context/cache invalidation, so MAP-04/05 remain partially verified.

For the local Online Retail setup, use the existing versioned profile and activation procedure in [database/README.md](../database/README.md). Do not rerun a one-time view-creation script for an existing version. Formal stakeholder approval must remain pending until the designated business approver records it.

## Tests and evidence

Run `npm test` here. PostgreSQL integration tests use `MCP_TEST_DATABASE_URL`; set it only to the restricted local MCP login and do not print it. Unit and stdio tests do not require a live database.

The current PostgreSQL-enabled suite passes 26/26 tests against both the Online Retail and synthetic databases with the existing 3,000 ms MCP statement timeout. Synthetic references are deterministic and test-only. Exact source metrics are checked with decomposed SQL because combined Online Retail aggregates vary with cache and concurrent load. The final 5-client, 100-request MCP run recorded 3 Online Retail errors/timeouts (monthly sales p95 3,041.9 ms) and 0 synthetic errors (monthly sales p95 56.1 ms). A separate authenticated five-session Dashboard run recorded 98/100 HTTP 500 responses; its p95 target is not met. No timeout, pool limit, SQL policy, persistent index, or historical data was changed. See [SRS traceability](../database/SRS_TRACEABILITY.md) for exact measurements and remaining requirements.

## Integration guidance

Discover tools and schemas dynamically. Use the mapping’s approved fields and relationships rather than hard-coding Online Retail table names. Send only the minimum approved nonsensitive summary to the LLM; detailed rows remain in the application path. A Business Admin role does not grant the assistant write capability.

The MCP service is not itself the Agent loop and is not a REST API. Member C owns Agent integration. The mapping contract is verified against the Online Retail source and a second, structurally different synthetic schema. The 50-case AC-02 fixture and 28 answerable reference SQL results are prepared; Agent end-to-end scoring is still outstanding.
