# QueryPilot

QueryPilot is a browser-based retail analytics website with a natural-language SQL assistant. The first release targets PostgreSQL retail datasets that have been prepared and approved by the technical team.

## Project structure

- `frontend/` — React website for dashboards, retail browsing, the assistant, and business administration.
- `backend/` — Express API for authentication, authorization, business operations, and assistant orchestration.
- `database/` — local development database setup and approved retail semantic-mapping guidance.
- `docs/` — the requirements specification, UI references, and technical documentation.

Member B maintains the database/MCP boundary and a deterministic synthetic second retail schema for compatibility checks. Setup and verified MCP integration procedures are documented in [database setup](database/README.md) and the [MCP integration handoff](mcp-server/INTEGRATION_GUIDE.md). The synthetic data is test-only and is not a second production dataset.

The AI assistant and MCP tools are server-side capabilities. Assistant database access must remain read-only for every role. Approved administrator forms use a separate, narrowly scoped write path.

## Requirements

- Node.js 22 or newer and npm
- Docker Desktop (optional, for a local PostgreSQL instance)

## Run locally

See the [Backend handoff for the team](docs/backend-handoff.md) for setup, the current milestone, verification, and remaining work. Use the [Agent continuation guide](docs/backend-agent-handoff.md) for API contracts and ownership boundaries.


## Project references

- [Software Requirements Specification](docs/SQL_Assistant_SRS.docx)
- [UI reference screens](docs/SQL-Assistant%20UI.zip)
- [System architecture](docs/system-architecture.md)
- [Database and mapping notes](database/README.md)

Never commit `.env` files, credentials, production data, generated SQL results, or user conversations.
