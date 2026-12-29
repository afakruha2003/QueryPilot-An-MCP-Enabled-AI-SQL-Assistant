# Integrating another retail schema

1. Create a versioned semantic mapping with approved objects, stable identifiers, metric definitions, explicit NULL semantics, filters, ranking rules, and unavailable concepts. Do not infer business joins or definitions from column names.
2. Create least-privilege read roles and approved views. Grant the MCP login only schema usage and SELECT on the approved views; grant the Backend browse login SELECT on its browse and analytics views. Keep form writes on a separate, narrowly scoped Backend writer role.
3. Add versioned browse and analytics JSON contracts and, only when that dataset has approved editable fields, a forms JSON contract. `formsPath` may be omitted. A schema without a reviewed form definition intentionally returns `503 FORMS_UNAVAILABLE`; no generic form writes are inferred.
4. Add an immutable profile JSON that points to these files and environment variable names. Use a distinct dataset ID/version. Start with a disposable local database and run MCP mapping tests, the isolated Backend switch suite, KPI/export/filter checks, role probes, and rollback tests.
5. Activate with a fresh request ID, verify dataset/version in API responses, then test rollback. Keep development approval visibly pending until business stakeholders sign off.

The synthetic `shop_demo` fixture intentionally has no Admin Forms because its purpose is compatibility and deterministic analytics testing. Its test reports that scoped capability as unavailable. Online Retail remains the configured form dataset. See `verification/synthetic-backend-switch.test.mjs` and `verification/dashboard-performance.test.mjs` for reproducible integration and load checks.
