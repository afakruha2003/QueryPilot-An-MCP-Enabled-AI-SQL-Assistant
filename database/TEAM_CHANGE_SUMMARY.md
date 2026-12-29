# QueryPilot team change summary

This report describes the current uncommitted worktree. No commit, push, merge, or revert was performed. No Frontend source file was changed. The live Online Retail database and Docker volumes were not mutated; Forms integration writes used disposable databases, and MCP integration used restricted read-only credentials.

## Backend

| File | Reason and change | Benefit | Possible side effect / contract impact | Verification |
|---|---|---|---|---|
| `backend/src/services/dashboard.js` | Added a 5-second result cache, same-key singleflight, 64-entry cache limit, 64 distinct in-flight key limit, dataset/version/relation/currency/filter/ranking keying, and generation-safe invalidation. Added explicit `nullPolicies.returns` support. | Avoids duplicate cold queries, improves repeated Dashboard response time, prevents stale in-flight results returning to cache after a successful Forms save or snapshot switch. Synthetic “no posted credit” now aggregates as zero only where mapping says zero. | Existing successful response shape is retained. A new overload path returns sanitized `503 DASHBOARD_BUSY`. Dashboard results are shared across authenticated users because current metrics are not user-scoped; future row-level permissions must extend the key or disable shared caching. External writes may be stale for up to TTL; cache invalidation is process-local. | `verification/dashboard-performance.test.mjs`; `verification/dashboard-cache-invalidation.test.mjs`; synthetic backend integration. |
| `backend/src/routes/retail-forms.js`, `backend/src/services/retail-snapshots.js` | Added an optional post-success callback and wired successful create/update commits to Dashboard cache invalidation. Dashboard is registered before Forms so the callback can close over its snapshot. | A committed form mutation is reflected on the next Dashboard request; unsuccessful/rolled-back writes do not invalidate as if committed. | API request/response contract is unchanged. Callback runs only after the controller resolves; any new write path needs the same hook. | `verification/isolated-admin-forms.test.mjs` passed 12/12 including audit rollback and concurrent Dashboard/Form access. |
| `backend/src/routes/assistant.js`, `backend/src/middleware/ai-rate-limit.js`, `backend/src/middleware/ai-rate-limit.test.js` | Added per-account fixed-window rate limiting after session authentication (default 10/minute, configurable, bounded 10,000-account map). | Limits excessive assistant requests and returns `429 AI_RATE_LIMIT` with `Retry-After`. | New 429 behavior is observable after threshold. State is process-local and not coordinated across Backend replicas. Two limiter unit tests pass; multi-replica limit is not verified. | `node --test backend/src/middleware/ai-rate-limit.test.js` 2/2. |

## Frontend

No Frontend source or component contract changed. The production build passed. API integration covers Admin/Employee authorization, Dashboard filters, CSV/PDF, AI and error paths; browser review was an in-app preview only and did not complete authenticated browser journeys or a multi-browser compatibility matrix.

## Database and evaluation

| File | Reason and change | Benefit | Possible side effect / contract impact | Verification |
|---|---|---|---|---|
| `database/schema/synthetic-retail-v1.sql`, `database/mappings/synthetic-retail-v1.json` | Represented absence of an associated posted credit as numeric zero and declared its semantic `nullAggregation` policy. Added approved existing-view adapter metadata. | Correct synthetic KPI semantics: gross 521.00 CAD, returns 40.00 CAD, net 481.00 CAD. Does not blanket-coalesce unknown metrics. | Synthetic-only view/mapping behavior. No Online Retail mapping or historical data changed. | MCP synthetic integration and isolated Backend switch test, 7/7. |
| `database/SECOND_SCHEMA_INTEGRATION.md` | Documented which multi-schema capabilities are automatic, mapping/configuration-bound, dataset-specific, and why synthetic Forms are unavailable. | Makes unsupported scoped features explicit without inventing generic edit rules. | No behavior change. | Synthetic Forms API returns documented `503 FORMS_UNAVAILABLE`; filters, ranking, CSV/PDF, MCP and AI smoke pass. |
| `database/evaluation/run-three-way-smoke.mjs`, `score-three-way.mjs`, `three-way-smoke-results.json` | Added executable direct-schema, MCP-without-semantic and MCP-with-semantic smoke modes plus a full artifact scorer; captured a one-question smoke. | Each of the three modes actually executed and returned the expected 521 CAD result; future full runs have a reproducible adapter/scorer interface. | Smoke timing includes setup/transport overhead for MCP and is not comparable model latency. The full 50-question evaluation was intentionally not run; prior result/model settings were unavailable. | Captured three results with model `gemini-3.5-flash-lite`; all result-correct. |
| `database/README.md`, `database/SRS_TRACEABILITY.md`, `database/FINAL_DELIVERY_CHECKLIST.md` | Updated benchmark, integration evidence, SRS limits, run instructions and completion checklist. | Team has current evidence and remaining release dependencies in one place. | Historical matrix rows retain their original 2026-12-07 context; follow-up evidence below them supersedes affected details. | Diff reviewed against executed runs and current test outputs. |

## MCP Server

| File | Reason and change | Benefit | Possible side effect / contract impact | Verification |
|---|---|---|---|---|
| `mcp-server/src/mapping.js` | Validates declared null aggregation semantics and approved existing-view dashboard mappings, columns and product label view. | Prevents unapproved/malformed mappings from defining adapter behavior. | Existing tools continue to work. Mapping metadata output now optionally exposes null policy fields. | Full MCP suite 27/27 with no skips. |
| `mcp-server/src/dashboard-adapter.js` | Generates Backend analytics config from the synthetic mapping’s already-approved views; carries null policy, currency, rankings and product labels. | Enables real Mapping → MCP adapter → Backend config flow, without test-side null-policy injection or rewriting existing SQL views. | `sql` is null for existing-view mappings by design; callers that execute generated SQL must honor this mode. | `mcp-server/test/mapping.test.js`; synthetic Backend integration 7/7. |
| `mcp-server/src/tools.js`, `mcp-server/test/mapping.test.js`, `mcp-server/test/synthetic-retail.integration.test.js` | Expanded semantic metric output schema and added existing-view/null-policy integration assertions. | AI/MCP consumers can observe explicit aggregation meaning; regression guards the contract. | Optional output fields are additive. | Live MCP suite 27/27; SQL write/DDL policy rejection covered. |

## Independent verification scripts

`verification/dashboard-performance.test.mjs` runs five sessions (one Admin, four Employees) with same/different filters and cleans its disposable DB/process even on startup failures. `verification/isolated-admin-forms.test.mjs` runs actual API calls in disposable application/retail databases. `verification/synthetic-backend-switch.test.mjs` verifies second-schema Backend/MCP/AI/export/filter/switch/rollback. `verification/dashboard-cache-invalidation.test.mjs` tests invalidation races and the distinct-key limit.

## Contract and ownership notes

No Frontend request/response field or component contract was changed. Dashboard and Forms endpoint shapes remain unchanged; new Dashboard overload and assistant rate limits add explicit 503/429 error paths. Synthetic mapping metadata is additive. Database DDL change is limited to the synthetic test fixture. Cache architecture is per process; multi-instance invalidation and distributed rate limiting remain deployment work for the Backend owner. Backend modifications should be reviewed by the Backend team member before release.
