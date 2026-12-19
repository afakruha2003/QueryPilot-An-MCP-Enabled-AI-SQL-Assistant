# Agent continuation guide for Member A

Read [the SRS](SQL_Assistant_SRS.docx) for the requirement IDs and [the team handoff](backend-handoff.md) for setup and status. Preserve the current Member A scope unless the user expands it. Member B owns retail schema and MCP. Member C owns provider integration, keys, prompts, and agent orchestration. Member D owns frontend design and reporting. A owns auth, REST APIs, business writes, application Docker setup and integration.

## Entry points and data model

- `backend/src/server.js` composes the Express application. `routes/` registers paths and middleware, `controllers/` handles HTTP responses, and `services/` implements business operations. `models/` contains database access and the application schema. `middleware/` contains request, session and role checks. `config/database.js` provides the pool and transaction helper.
- `backend/src/models/accounts.sql` defines the `app` schema. `setup.js` installs the initial schema and bootstraps an administrator. Use versioned migrations for future structural changes and preserve existing accounts and audit history.
- `frontend/src/api.js` is the same-origin fetch wrapper. `App.jsx` restores the cookie session and handles sign-out and 401 session notices. The login, employee, password and audit screens consume API responses. UI navigation visibility is presentation only.
- IDs backed by PostgreSQL bigint are JSON strings. Session cookies are opaque, HTTP-only, same-site and secure in production. The database stores token hashes. Protected requests renew the idle window. Resetting or deleting an employee revokes sessions. Cookie-authenticated mutation requests require the exact configured Origin. Keep the shared-origin proxy architecture unless you explicitly redesign CSRF and CORS.
- Preserve audit snapshots as permitted fields only. Account actions and audit entries commit together. Actor identity and target IDs survive account deletion. Never store passwords, hashes, recovery metadata or session tokens in snapshots.

## API contract

| Method and path | Request and successful response |
| --- | --- |
| GET /api/health | Readiness probe for the app database and account table |
| POST /api/auth/login | `{username,password}` → `{user}` and session cookie |
| GET /api/auth/me | `{user}` |
| POST /api/auth/logout | 204, including when already signed out |
| POST /api/auth/password | `{currentPassword,newPassword}` → 204 and revokes all sessions for that account |
| POST /api/auth/recovery | `{email}` → generic 202 response. Configured SMTP sends a link for a registered administrator. |
| POST /api/auth/recovery/reset | `{token,password}` → 204, consumes the 30-minute single-use token and revokes sessions |
| GET /api/employees | Admin only, returns `{employees}` |
| POST /api/employees | Admin only, `{username,fullName,password}` → 201 and `{employee}` |
| POST /api/employees/:id/password | Admin only, `{password}` → 204 and revokes that employee's sessions |
| DELETE /api/employees/:id | Admin only, permanently deletes an employee and revokes sessions → 204 |
| GET /api/audit?before=ID | Admin only, returns up to 50 `{events,nextCursor}`, descending by ID. Omit before for the first page. |

Account responses expose `id, username, fullName, role, lastSignIn`. Audit responses expose `id, actorId, actorUsername, action, targetType, targetId, occurredAt, oldValues, newValues`. Errors expose `{error:{code,message,referenceId}}`. Expected access denials use 401 or 403. Preserve those response shapes when extending routes.

The recovery module keeps SMTP credentials on the server and stores token hashes in `app.password_recovery`. Re-run the setup against an existing development database to install the table and register the bootstrap administrator’s recovery address. The link carries the token in the browser fragment. Keep response text independent of registration and do not log SMTP content, addresses or tokens.

## Integration boundaries

1. The app database holds accounts and audit events. When B supplies a retail database, use a separate connection configuration and approve mappings before serving data (MAP-01 through MAP-06). Do not treat physical names as business definitions.
2. Keep browsing and form writes on distinct credentials and enforce field allowlists. Preserve historical invoice and sales amounts. Retail deletion is outside scope. Include version checks on edits and record audit events, with a transaction strategy that accounts for separation of stores.
3. Dashboard and assistant calculations must share approved metrics, filters, currencies and date rules (FR-12). The assistant integration must carry the authenticated user, active dataset ID, and mapping version. Link the service supplied by C once its contract is agreed. GPT provider credentials and model orchestration belong to C.
4. Test cross-role access, session expiry and revocation, and audit output using the smoke script. Extend those checks as new protected routes are added. Retail and assistant screens still contain preview states. Keep feature status explicit and don't return fabricated retail results.

## Retail browse routes

`backend/src/services/retail.js` owns startup validation of the approved view, query construction, bounded reads and CSV generation. `frontend/src/pages/RetailDataPage.jsx` uses the shared API wrapper for JSON and CSV.

- `GET /api/retail/records` takes optional `search`, `country`, `status`, `page`, and `size` (50, 100 or 250). Returns `{dataset,columns,filters,page,rows,hasNext}`. Values are strings or null. Search matches invoice or product case-insensitively. Optional filters apply only when the field is mapped.
- `GET /api/retail/records.csv` uses the same filter values and permissions as browsing and supports expected `dataset` and `version`. It returns a UTF-8 CSV attachment. Stale dataset identity returns 409. Missing approved configuration returns 503 after authentication on both endpoints.
- Keep view and column names server-controlled. Add user filter values as PostgreSQL parameters. The viewer contract is documented in [database notes](../database/README.md#browse-adapter-for-member-a).


## Retail form routes

`backend/src/services/retail-forms.js` activates approved forms only when their dataset ID and mapping version match the active browse configuration. Every form and retail-audit request requires an authenticated Business Admin. Keep this path separate from the assistant.

- `GET /api/retail/forms` returns `{dataset,forms}`. `GET /api/retail/forms/:form` returns `{fields}` with approved input metadata and lookup labels.
- `GET /api/retail/forms/:form/records/:id` returns `{record:{id,version,values}}`. `POST /api/retail/forms/:form/records` creates a record. `PUT /api/retail/forms/:form/records/:id` updates an existing record.
- Writes take `{dataset,configurationVersion,values}` with an additional `recordVersion` on updates. Values are strings or null. Key, version and protected fields are managed by the backend and approved DB grants. Keep HTTP 409 for stale revisions and configuration changes.
- `GET /api/retail/audit?before=ID` reads the active dataset’s retail-form audit events. The app audit endpoint continues to serve account events. See [database notes](../database/README.md#approved-retail-write-forms) for privileges, transaction boundaries and backup implications.

## Dashboard routes

`backend/src/services/dashboard.js` owns analytics configuration, read-only aggregations and PDF report generation. Both routes require a session and use the same approved view and filter logic. The dashboard issues its series queries in one repeatable-read transaction. Each request is bound to the registered dataset ID and mapping version.

- `GET /api/retail/dashboard` returns `{dataset,currency,filters,generatedAt,kpis,capabilities,monthly,countries,products,limits,productRanking}`. Numeric values are exact decimal strings or null. An absent series is null. An available series with no matching rows is an empty array.
- Both dashboard routes accept `from`, `to`, `country`, `product` and optionally expected `dataset` and `version`. `GET /api/retail/dashboard.pdf` returns a PDF attachment. Keep 503 for an unavailable configuration and 409 for version mismatches.
- The view must already encode the approved definition of each fact. Keep money and joins consistent with the team’s semantic mapping. Preserve null for missing returns and undefined ratios. Runtime snapshots support a single Express process. Shared AI context invalidation remains integration work.

## Retail snapshot lifecycle

`backend/src/services/retail-snapshots.js` builds a private Express router and resource set per active retail configuration. New requests capture the active router. Retired pools drain after requests release the snapshot. Startup environment settings remain supported. In operator-file mode, keep optional feature validation within snapshot construction and only publish a new generation after complete validation.

`GET /api/retail/generation` returns an opaque token without updating sessions. React polls it while signed in, remounts the current page after a change and shows a notification. If a future assistant integration adds persistent or in-flight context, bind that context to the captured dataset/version and invalidate it on generation changes. The current rollback pointer is process-local. See the [runtime activation runbook](../database/README.md#runtime-activation-for-the-express-api) for restart and multi-instance limitations.

## Application backup and restore

The optional `backups` Compose profile uses `database/backup-app.sh` for scheduled and manual archives. It writes a private temporary file and publishes a completed archive only after the dump and archive listing succeed. The retention job runs after successful scheduled backups in the dedicated volume. `database/verify-app-restore.sh` restores only into a uniquely named scratch database created by the script. Keep live sessions, reset tokens, secrets and retail data out of this application backup. See the [runbook](../database/README.md#application-backup-and-restore) for operations and scope.
