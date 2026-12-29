# Database setup and retail mappings

> **Local development status (2026-12-07):** PostgreSQL 16 runs on loopback port `5433`. Online Retail retains 541,909 invoice lines and development-only mapping `1.2.1-rule-candidate`; formal stakeholder approval remains pending. A separate test-only `querypilot_retail_synthetic` database now demonstrates a different retail schema. The MCP suite passed 26/26 tests across both databases. Live authenticated Business Admin Forms reads and Dashboard KPI/filter calls succeeded; no live catalog or retail audit record was written. The five-user Dashboard and MCP load checks expose unresolved p95/timeouts described below. This is not a release configuration.

The application database and the active retail dataset are separate concerns and must use separate credentials. The root Docker Compose file provides only a local development PostgreSQL instance; it does not create or import a retail dataset.

The technical team prepares retail data as related PostgreSQL tables and approves a versioned semantic mapping before activation. Add real mapping files only after the dataset, business rules, editable fields, and required versus optional concepts are agreed. Do not infer joins, sales definitions, or physical table names from the UI.

The assistant must connect with a read-only role. Business form writes use a separate narrowly scoped role and are restricted to approved tables and fields. Retail record deletion and schema changes are outside the first release.

## Local application status and manual check

The local app uses `http://127.0.0.1:5173/`, Backend port `3001`, and PostgreSQL `127.0.0.1:5433`. Business Admin login is provisioned locally. The Retail Data page and CSV export use the customer-free browse projection. Dashboard uses the development-approved mapping. The running Backend currently loads the operational product catalog form under mapping `1.2.1-rule-candidate`; authenticated list and field-definition reads were verified. The live catalog and retail audit table remain empty. The Assistant route is connected to the configured Gemini service; one-question Turkish and Arabic targeted smoke checks and isolated synthetic mapping/AI integration are documented below. This does not represent full AI accuracy acceptance.

To reproduce, keep the existing PostgreSQL service running, start the Backend with `npm run dev:backend`, then the Frontend with `npm run dev:frontend`. Backend smoke tests create and remove a disposable employee and write test audit events; use an isolated application database. Admin and Employee form authorization and mutation behavior are covered by the isolated Phase 5 integration checks recorded in `database/SRS_TRACEABILITY.md`.

## Local application database

Start the local instance with `docker compose up -d postgres`. Development credentials are for local use only. Configure any real dataset connection separately through protected server-side environment or deployment settings; never add production connection strings to the repository.

## Browse adapter for Member A

The Express adapter uses a separately configured PostgreSQL role that can select from an approved browse view. This small JSON contract is for the browsing and CSV endpoints. The approved semantic mapping remains the source of business meaning, joins and metric definitions. Member B should create the view and provide the reviewed values below when the dataset is ready.

Example configuration shape for a disposable test fixture:

```json
{
  "datasetId": "fixture",
  "version": "1",
  "label": "Retail test fixture",
  "schema": "reviewed_projection",
  "view": "browse_v1",
  "key": "stable_line_id",
  "columns": {
    "invoice": "invoice_code",
    "product": "product_name",
    "country": "market"
  }
}
```

- Set `RETAIL_READ_DATABASE_URL` and `RETAIL_BROWSE_CONFIG` in server settings. The latter points to the reviewed JSON file. Leave them unset until the view is approved.
- The view must expose only permitted records and must provide a unique, non-null, consistently sortable row key. The technical team validates those properties as part of approving the view. The API validates view existence, projected columns, and its own role's view privileges at startup.
- The required fields are `invoice` and `product`. The optional fields are `date`, `units`, `gross`, `country`, and `status`. Provide a field only when the mapping defines it. For example, `gross` must already reflect the approved gross line amount rule. Fields are rendered as text, with nulls displayed as unavailable.
- Keep the read role separate from the app account role and later form-write role. Grant only what browsing needs. The API uses read-only transactions and a statement timeout. Deployments choose the actual dataset and mapped view. Change the configuration version whenever its meaning changes.
- This adapter is part of the immutable runtime snapshot. Full semantic mapping approval and assistant context invalidation remain integration work under MAP-01 through MAP-06.


## Approved retail write forms

Set `RETAIL_WRITE_DATABASE_URL` to a dedicated writer and `RETAIL_FORMS_CONFIG` to an approved JSON file. Its `datasetId` and `version` must match the active browse configuration. Install [retail-form-audit.sql](retail-form-audit.sql) as the retail database owner so writes and their audit events share a single transaction.

Example configuration for a disposable test schema:

```json
{
  "datasetId": "fixture",
  "version": "1",
  "forms": [{
    "id": "product_details",
    "label": "Product details",
    "schema": "operations",
    "table": "products",
    "key": "product_id",
    "versionColumn": "revision",
    "fields": [
      {"column": "description", "label": "Description", "type": "text", "required": true, "maxLength": 120},
      {"column": "category_id", "label": "Category", "type": "reference", "required": true,
       "lookup": {"schema": "reviewed_projection", "view": "category_options", "key": "id", "label": "name"}}
    ]
  }]
}
```

- Each configured table needs an immutable primary key generated on insert and a non-null integer revision with a default. Any other authorized writer must advance that revision on every edit. Grant the app writer column-level `SELECT` on the key, revision and displayed fields, column-level `INSERT` on editable fields, and column-level `UPDATE` on editable fields and revision.
- Keep historical invoice and sales values and sensitive fields outside the reviewed field list and outside the writer's column grants. Grant `SELECT` on approved lookup views and `INSERT` and `SELECT` on the dedicated audit table. Keep table ownership, broad write grants and delete permissions with separate operational accounts.
- Supported fields are `text` with a maximum length, `integer` (32-bit), `choice` with a finite strings list, and `reference` with an approved lookup view. Reference options require stable IDs and understandable labels and are limited to 200. Enforce foreign keys and business constraints in the database as well.
- Audit rows contain only configured permitted values. The audit page shows retail-form and account events in separate views. Include the retail audit table in the retail backup and restore plan.

### Online Retail operational catalog

`schema/005-operational-product-catalog.sql` adds the sparse `retail_data.operational_products` table without backfilling, editing, or deleting historical product rows. `catalog_id` is a generated form/API key equal to immutable `stock_code`; `display_name` is the only editable business value. The table is intentionally sparse: create a row to add a new operational product or establish a current display-name override for an existing StockCode. This does not create invoice lines or sales. Catalog-only products are marked unclassified and excluded from merchandise rankings.

`database/forms/online-retail-v1.2.1-development.json` is the dataset-specific form allowlist. Its active loopback profile is `database/runtime/online-retail-local-v1.2.1-rule-candidate-dev.json` and identifies `RETAIL_WRITE_DATABASE_URL`. The login role inherits only the `querypilot_retail_writer` group. The root `.env` keeps the generated local-only writer URL; never print or commit it. The running Backend has loaded this profile. A future profile or environment change may require the Backend to reload or restart before the change is active.

The database trigger rejects any StockCode change and sets the revision on insert/update. The Backend form engine submits StockCode again on update, so the UI may accept an attempted edit but the database rejects it with a validation error. Audit insertion uses the same retail database transaction as the catalog mutation. The label view `product_labels_v1_2_1_dev` prefers an operational display name while retaining the base mapping classification and ranking flag. With no operational override, existing curated and candidate labels, classifications, and ranking eligibility remain unchanged. Only catalog-only codes absent from the base mapping are unclassified and not ranking-eligible. Historical `products.description` remains unchanged.

Sign in as Business Admin and open Admin Forms. Select `Operational product catalog`. The verified local process returns its form definition; live create/update requests were intentionally not sent, so the production-like local catalog remains empty. In an isolated database, **Start a new record** creates a new product or establishes a display-name override for an existing StockCode; the same StockCode cannot be entered twice. The returned record ID is its StockCode. Updating its display name advances the revision, while StockCode changes are rejected. Employee and unauthenticated write requests are denied. The forms API is `GET /api/retail/forms`, `GET /api/retail/forms/product_catalog`, `POST /api/retail/forms/product_catalog/records`, and `PUT /api/retail/forms/product_catalog/records/{StockCode}`.

To roll back write access and restore the original label view without deleting operational or audit data, run `schema/rollback-005-operational-product-catalog.sql` as the retail database owner. A restored Backend profile should also omit `formsPath` and `writeUrlEnv` before the service is restarted.

## Approved analytics projection

Set `RETAIL_ANALYTICS_CONFIG` to a reviewed JSON file and keep its dataset ID and version aligned with the browse configuration. The same dedicated read role needs SELECT on the analytics view. Its definition should implement the approved mapping’s joins, eligibility, money conversion, country definition and business date. Member C should consume the same approved metric contract through the service boundary agreed with B and A.

```json
{
  "datasetId": "fixture",
  "version": "1",
  "currency": "SAR",
  "schema": "reviewed_projection",
  "view": "analytics_v1",
  "productRanking": "gross",
  "columns": {
    "gross": "eligible_gross_amount",
    "saleId": "eligible_invoice_id",
    "returns": "positive_return_amount",
    "returnId": "eligible_return_id",
    "date": "business_date",
    "country": "market",
    "product": "product_label",
    "saleUnits": "eligible_sale_units"
  }
}
```

- The mandatory fields are `gross` and `saleId`. The view must emit a nonnegative gross amount, with zero on return-only rows. Sale IDs must identify distinct eligible sales invoices and be null on other rows. The view’s grain must avoid duplicating eligible amounts when joining tables.
- If returns are mapped, supply the nonnegative return magnitude per fact and zero for eligible facts without returns. Null amounts cause dependent totals to appear unavailable. Leaving out the field disables returns and net sales. The optional return ID identifies a distinct eligible return transaction and is null on other rows.
- Supply a business-date column with the approved business timezone already applied. Date filters are inclusive. Product and country use case-insensitive exact matching against approved labels. Define unambiguous, stable grouping labels. Omit unsupported dimensions.
- Choose `gross` or `saleUnits` as the approved product ranking, or omit ranking to leave the chart unavailable. The configured ranking applies to eligible sales rows. Country charts show gross sales. The UI and report disclose the bounds for monthly and country series.
- The PDF is a textual summary of the dashboard results and series. To export labels outside printable ASCII, configure `RETAIL_PDF_FONT` with a server-side path to a TrueType or OpenType font that covers the dataset’s scripts and verify the result. Use a reviewed, locally installed font.

## Online Retail 1.2.1 local development activation

The SRS reserves named stakeholder approval for the implementation baseline. This profile uses the explicit `development-approved` state and leaves `decisionState.formalStakeholderApproval` as `pending`; it is for the loopback development database only and must not be described as formal approval.

`dashboardAdapter` in `mappings/online-retail-v1.2.1-rule-candidate.json` is the source for the Dashboard analytics projection and its adapter config. `mcp-server/src/dashboard-adapter.js` builds the view SQL and config; Backend consumes that generated config through its existing `analyticsPath` interface. The generic Backend and Frontend source remain unchanged. Development-approved connections are restricted to loopback hosts.

The version-specific activation script `node database/activate_local_dashboard_mapping_v1_2_1.js` uses the local owner URL from ignored `database/.env.local`, creates versioned views without changing source records, grants SELECT to the existing Backend/MCP read roles, writes ignored runtime profiles, and publishes the activation command. It refuses unexpected hosts, database state, or pre-existing versioned views. Do not rerun it for the already-created version.

For manual Dashboard verification, sign in as Business Admin and check dataset version, KPIs, monthly/country/product series, filters, empty results, and unavailable metrics. Run `npm test` from `mcp-server` with `MCP_TEST_DATABASE_URL` set to the restricted local MCP connection; run `npm run test:backend` only against an isolated application database. Never print environment values. The generated runtime profile is ignored and local-only; traceability records actual results and remaining MAP-04 cross-process/cache limitations.

## Runtime activation for the Express API

For a single API process, set `RETAIL_ACTIVATION_FILE` to a command JSON path in a directory writable only by technical operators. Keep the associated profile and mapping files in protected versioned storage. The API checks the command every three seconds. Publish complete files through a temporary file and atomic rename so the API never sees a partial command.

A profile references the files validated by the existing browse, forms and analytics modules:

```json
{
  "datasetId": "fixture",
  "version": "2",
  "readUrlEnv": "RETAIL_READ_DATABASE_URL_SECOND",
  "writeUrlEnv": "RETAIL_WRITE_DATABASE_URL_SECOND",
  "browsePath": "browse-v2.json",
  "formsPath": "forms-v2.json",
  "analyticsPath": "analytics-v2.json"
}
```

Connection strings are environment values. Use an existing `RETAIL_READ_DATABASE_URL` or a variable with that prefix plus an uppercase suffix, and the corresponding write prefix for forms. Paths inside the profile are relative to the profile file. Omit an optional module path if the approved dataset does not support that feature.

To request activation, publish `{"requestId":"switch-002","action":"activate","profile":"profiles/retail-v2.json"}`. The profile path is relative to the command file. Confirm the request ID, dataset and version in the API log, then confirm the new identity in retail views. If validation fails, the previous configuration stays active. Fix the problem and publish a new command ID. Each approved dataset/version pair should identify immutable configuration files.

To roll back within the running API process, publish `{"requestId":"undo-002","action":"rollback"}`. The previous profile is revalidated before it replaces the current profile. The operator retains both versions on disk. After a restart, use an explicit activate command for the reviewed target profile. The previous-profile pointer and used-version registry are process-local. Reconcile the command file with the desired startup profile before restarting. Multi-instance coordination and assistant context integration still need an agreed deployment/service contract.

## Application backup and restore

After setting up the account schema, run `docker compose --profile backups up -d backup` to start the optional application backup worker. It creates a custom-format archive at startup and schedules the next run 24 hours from the start of each successful attempt. An unsuccessful backup is retried after one minute. Completed archives are written to the dedicated `querypilot-app-backups` volume. Cleanup runs after a successful scheduled backup and deletes archives at least seven days old.

Before major application database changes, run `docker compose --profile backups run --rm backup once` and record the printed filename. Use `docker compose logs backup` to review worker output. The archive contains the `app` schema and durable application records, including accounts and business audit events. Sessions and one-time password recovery data are excluded so restores require a fresh sign-in. Environment and approved mapping files are managed separately. Retail databases and their audit records need a separate backup plan.

To verify a particular archive locally, run:

```sh
docker compose --profile backups run --rm --entrypoint /bin/sh backup /ops/verify-app-restore.sh app-REPLACE-WITH-ARCHIVE.dump
```

The verifier creates its own temporary database on the local PostgreSQL instance, restores the archive in one transaction, checks that an administrator survived and temporary authentication data is absent, and reports account and audit-event counts. It removes its test database after the check. Restore into an isolated environment for release rehearsals and compare restored records with expected evidence before approving a cutover. The Compose job assumes a development database owner. Configure dedicated backup and restore operators, restricted off-host storage, and deployment monitoring before using this workflow with production data. Retain reviewed settings and mapping versions in protected storage alongside the documented recovery plan.

## Second-schema compatibility fixture

`querypilot_retail_synthetic` is a deterministic, explicitly synthetic test database. It uses `shop_demo` tables `market`, `product_catalog`, `sales_order`, `sales_line`, `credit_note`, and `credit_note_line`, with different names and keys from Online Retail. The MCP role receives schema usage and SELECT only on `sales_analytics_v1` and `product_directory_v1`; it receives no base-table grants. The fixture contains no personal data, customer identity, discount, or tax. Currency is constrained to CAD, order timestamps are `timestamptz`, analytics dates are UTC calendar dates, paid orders contribute gross sales, and only posted credit notes contribute financial reversal amounts. Credit notes do not prove physical returns or cash refunds. Shipping fees are included in total gross but excluded from merchandise rankings.

From the repository root, run `npm ci --prefix mcp-server` once if MCP dependencies are not installed, then `node database/setup-synthetic-retail-v1.mjs`. The script uses the existing local `DATABASE_URL`, refuses non-loopback targets, creates the database if it does not exist, and never drops or changes `querypilot_retail`. DDL and deterministic seed statements are in `schema/synthetic-retail-v1.sql` and `seed/synthetic-retail-v1.sql`. The mapping is `mappings/synthetic-retail-v1.json`; formal stakeholder approval remains pending. Admin Forms are intentionally not configured for this dataset, so the Backend must remain on the Online Retail profile.

Set `MCP_TEST_DATABASE_URL` and `MCP_TEST_SYNTHETIC_DATABASE_URL` to the restricted MCP login on the corresponding databases. Run `npm test` in `mcp-server`. The integration suite covers all five tools, reference aggregates, filtering, ranking, view-only discovery, and rejected writes. `node mcp-server/scripts/verify-ac02-references.js` checks the 28 answerable SQL references in `evaluation/ac02-retail-questions-v1.json` against the databases while applying the MCP SQL validator. The fixture contains 50 total question cases (25 per schema), including joins, contextual follow-ups, unavailable and ambiguous requests, and unsafe prompts. It is reference preparation only; it does not measure AI accuracy.

`database/evaluation/run-three-way-smoke.mjs` runs one controlled synthetic question through LLM + schema, LLM + MCP with structural metadata only, and LLM + MCP with semantic mapping. The second MCP process uses a validated mapping stripped of business metric/concept metadata, while its approved-view allowlist and read-only SQL policy remain active. `database/evaluation/score-three-way.mjs` scores separately captured 50-case `llm-schema`, `llm-mcp-no-semantic`, and `llm-mcp-semantic` runs for accuracy, SQL/result correctness, refusal/clarification, latency, and errors. The three-mode smoke result is `database/evaluation/three-way-smoke-results.json`; it does not run or replace the full 50-case accuracy evaluation. No earlier full-score artifact or model settings were found, so no full comparative score is claimed.

Run the controlled smoke from the repository root with `node database/evaluation/run-three-way-smoke.mjs`. It makes three Gemini requests using the current provider default settings and restricted synthetic database login. To score a separately captured full comparison later, use `node database/evaluation/score-three-way.mjs <results.json> <report.json>`; input must include one case record per fixture case for each mode, model name, and model settings.

## Phase 6 performance and retail recovery evidence

## Follow-up verification and Dashboard cache

After the original Phase 6 run, an isolated Backend process was started against the Online Retail dataset with five independent authenticated sessions (one Admin and four Employees), 100 requests per phase, and no-filter plus distinct country/product/date filters. Latest run: same-filter cold cache 100/100 success, mean/median/p95/max 235.8/6.2/10.7/4,600.0 ms; same-filter warm 100/100, 6.3/6.2/7.6/8.1 ms; distinct-filter cold 100/100, 20.8/5.2/13.6/859.4 ms; distinct-filter warm 100/100, 6.7/6.4/11.0/12.1 ms. All phases had 0% HTTP error and zero statement-timeout errors. PostgreSQL shared buffers were not flushed, so “cold” means empty process-local application cache. Across the test the read-only workload delta was 108,077,056 temp bytes, 7 temp files, 0 blocks read and 690,597 buffer hits. Historical before measurement was 18/100 HTTP 200, 82/100 HTTP 500, p95 7,536 ms. These runs are not fully identical: the new script adds four employee accounts and distinct filters, and cold runs remain dependent on current PostgreSQL buffer state.

Reproduce using `node verification/dashboard-performance.test.mjs`. It starts and removes only a disposable Backend process/temp directory and disposable application database, uses the configured read login for measurements, and does not flush or write retail data. The five-second SRS goal is met for each measured 100-request p95; the latest same-filter cold maximum was 4,600 ms. The test keeps the existing three-second statement timeout and pool max of four. Identical concurrent requests are coalesced. Result cache TTL is five seconds and is bounded to 64 entries; in-flight work is also bounded to 64 distinct keys and excess distinct work receives sanitized HTTP 503 `DASHBOARD_BUSY`. Cache keys include dataset ID/version, analytics relation/currency, requested filters and ranking. Cache values are shared only within one Backend process after each request has passed session authorization; current Dashboard data is not user-specific. A successful form commit invalidates the process cache. Cache identity/generation guards prevent an old in-flight request from repopulating the cache after invalidation or switching. `generatedAt` continues to represent calculation time, including on a cache hit; it is not a “last fetched” timestamp. Cross-process invalidation remains a deployment-level limitation.

An isolated Admin Forms integration scenario confirms create/update commits, retail audit insertion, cache invalidation, refreshed Dashboard KPI values, employee denial, stale-write conflict, concurrent Dashboard/Form access and audit-failure rollback. The fixture uses temporary databases and a mock analytics view; it does not mutate Online Retail.

`database/evaluation/run-three-way-smoke.mjs` runs one controlled prompt through direct read-only PostgreSQL schema access, MCP without semantic mapping, and MCP with the synthetic semantic mapping. Its captured result is `database/evaluation/three-way-smoke-results.json`; all three returned the expected 521 CAD gross amount. This is a one-question connectivity/behavior smoke only, not the 50-question accuracy evaluation or a statistically meaningful comparison. It records model/provider and elapsed time, but the MCP modes include setup overhead, so timings are not a model latency comparison. Re-run only with the needed local provider credentials and isolated/restricted DB profiles. The scorer accepts a separately captured full evaluation artifact; no prior full-run artifact/model settings were available, and the full 50-question run was not repeated.

The synthetic fixture's sales lines now use numeric zero for “no associated posted credit”; unavailable/unknown metrics remain NULL. Its mapping declares `nullAggregation: zero` with the business meaning, and generated analytics config carries the policy to Dashboard. Synthetic API regression returned gross 521.00 CAD, returns 40.00 CAD and net 481.00 CAD. Existing Online Retail KPI checks remain unchanged. See [second-schema integration guidance](SECOND_SCHEMA_INTEGRATION.md).

These results supersede the historical Dashboard load result below for the implemented code, while the earlier values are retained as the before measurement.

The reproducible workload in `mcp-server/scripts/phase6-benchmark.js` uses five MCP stdio clients, a 25-request single-client baseline, and 100 mixed requests per dataset (20 samples per workload category). On the local Windows host and PostgreSQL 16 container, natural cache state (not flushed), and the unchanged 3,000 ms MCP query timeout, the final default-role run measured 3.01 requests/second for the 25-call Online baseline and 7.61 requests/second for its 100-call five-client workload; it recorded 3 errors/timeouts. Online monthly sales median/p95/max was 1,242.4/3,041.9/3,509.1 ms, with 3 errors; product revenue ranking was 1,050.9/1,759.6/2,005.6 ms, with 0 errors. The corresponding synthetic baseline throughput was 9.74 requests/second and its five-client throughput was 119.57 requests/second, with 0/100 errors. Synthetic monthly sales median/p95/max was 30.4/56.1/343.2 ms; revenue ranking was 29.4/64/289.4 ms. A separate temporary role-scoped `work_mem=64MB` experiment recorded 7/100 Online errors, with monthly p95 3,188.2 ms and ranking p95 3,093.3 ms; the setting was reset because concurrent results did not improve. These are MCP request latencies, and timed-out/failed samples remain included.

The combined Online Retail metric SELECT succeeded once through MCP in 2,479.7 ms. `EXPLAIN ANALYZE` showed one scan of 541,909 fact rows and a 24,264 KB external merge sort that read/wrote temporary blocks; at transaction-local `work_mem=64MB`, the tested Dashboard KPI plan used an in-memory quicksort and completed in 2,112.7 ms. This isolated-query improvement did not fix concurrency. No index, persistent work-memory setting, timeout change, or materialized cache remains. The authenticated Dashboard returned the exact full KPI references, filter options, a date/country/product-filtered result, and empty-result zeros. Under five authenticated sessions making 100 Dashboard requests, 98 returned sanitized HTTP 500 `INTERNAL_ERROR` in both runs: before the temporary tuning p95 was 5,861.9 ms (median 4,048.2 ms, max 9,713 ms); after it p95 was 5,820 ms (median 3,198 ms, max 9,453 ms). Neither run met the 5-second dashboard target. Member A should inspect `backend/src/dashboard.js` `queryDashboard` and its three-second retail pool in `backend/src/retail.js`; no Backend source was changed.

`node database/verify-backup-restore.mjs` performs a temporary custom-format `pg_dump` of `querypilot_retail`, restores only into `querypilot_restore_verify_phase6`, checks 541,909 lines, 5,749 source products, 23 constraints, financial metrics, operational catalog/audit structure, the three mapping-approved MCP objects, and read/write grants for MCP and the Backend writer, then removes the recovery database and archive. This manual restore check passed. It does not prove automatic retail backup cadence, seven-day retention, off-host protection, RTO/RPO, or an operator runbook. The separate application backup worker does not by itself establish retail-database backup compliance.
