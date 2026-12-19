# Assistant and MCP boundary

The assistant is a backend capability, not a browser-side integration. Its eventual orchestration layer should call a dedicated MCP server that exposes only approved schema and semantic metadata plus a validated read-only query tool.

Before enabling database tools, implement structural SQL validation, parameter and resource limits, statement timeouts, query cancellation, active-configuration versioning, and a least-privilege PostgreSQL read-only role. Never send detailed retail result rows to the language model. Do not add write tools to MCP, including for Business Admins.

The administrator form API must remain a separate, allowlisted write path with backend validation and audit recording. Do not route form writes through the assistant.

## Run the assistant locally

1. From the repository root, run `npm ci` and `npm ci --prefix mcp-server`.
2. Follow `docs/backend-handoff.md` to set up the application database and create a sign-in account.
3. Follow `database/README.md` to prepare Online Retail and activate the local `1.2.1-rule-candidate` profile.
4. In your local `.env`, set `GEMINI_API_KEY`, `MCP_DATABASE_URL` for the MCP read-only login, `RETAIL_READ_DATABASE_URL` for the separate browse login, and `RETAIL_ACTIVATION_FILE` for the generated activation file. Set `MCP_QUERY_TIMEOUT_MS=10000` for the local demo.
5. Run `npm run dev:backend` and `npm run dev:frontend` in separate terminals. Open `http://localhost:5173`, sign in, and select **AI assistant**.

The assistant uses Gemini 3.5 Flash-Lite. Keep `.env`, credentials, and generated runtime files local.

## Verify the setup

- Ask `How many eligible orders are in the entire dataset?` Expected result: `20002`.
- Ask `What were net sales in November 2011?` Expected result: `1461756.2500`.
- Ask `How did we do?` Expected result: the assistant asks for a metric or period.
