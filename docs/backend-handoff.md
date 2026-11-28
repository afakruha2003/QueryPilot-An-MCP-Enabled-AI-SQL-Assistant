# Backend handoff for the team

## What you can run today

The first Member A milestone covers sign-in, logout, 30-minute idle sessions, password change, administrator employee management, and the business audit trail for account changes. Express enforces admin access even on direct requests. React uses the existing login and admin screens and has a change-password screen. UI Preview remains available for demonstrating unfinished screens.

The SRS coverage in this milestone is ACC-01 and ACC-03 for account routes, FR-01 through FR-03, the account portion of FR-09, and parts of SEC-05, SEC-06, SEC-08, and NFR-05. This is a development milestone. See the outstanding work below for release requirements.

## Run locally

Use Node.js 22 or newer, npm, and Docker Desktop with the Linux engine, or a dedicated development PostgreSQL database.

1. Run `npm ci` at the repository root.
2. Copy `.env.example` to `.env`. Choose an admin username and a private password of at least 12 characters and at most 72 UTF-8 bytes. Configure `POSTGRES_PASSWORD` and a matching `DATABASE_URL` (URL-encode special characters in the URL). Do not commit `.env`.
3. Run `docker compose up -d --wait postgres`. The password in Compose initializes a fresh volume. Existing volumes retain their original credentials. If using your own PostgreSQL server, configure its URL and skip Compose.
4. Run `npm run setup:backend` to create the app tables and the initial administrator. Re-running the setup does not reset the existing administrator password. Keep bootstrap credentials out of shared files and remove the bootstrap password from the environment after initialization.
5. Run `npm run dev:backend` and `npm run dev:frontend` in separate terminals. Open `http://localhost:5173` and sign in with the bootstrap credentials. Vite proxies `/api` to `127.0.0.1:3001`. Keep the origin consistent with `FRONTEND_ORIGIN`.

## Configure administrator recovery

Set `BOOTSTRAP_ADMIN_EMAIL` to the registered recovery address and run `npm run setup:backend` again to register it. This leaves the password unchanged. Configure `SMTP_HOST`, `SMTP_PORT` and `SMTP_FROM`, plus `SMTP_USER` and `SMTP_PASSWORD` if required by the mail provider. SMTP uses TLS for port 465 and requires STARTTLS on other ports. Restart the API. For a local mail sink, `SMTP_LOCAL_INSECURE=true` is accepted only with a loopback SMTP host in development.

Use the recovery link on the sign-in screen with a disposable development administrator. Verify that a registered and unregistered address see the same message and that only the registered inbox receives mail. Use the link once, check that older sessions stop working, try the same link again, and sign in with the new password. A link expires after 30 minutes and a subsequent request replaces it. Configure and verify actual email delivery before release.

## Verify the milestone

Create an employee from the admin screen. In a separate browser profile, sign in as that employee and confirm the admin screens are hidden. Change the employee's password and sign in again. From the admin session, reset or delete the employee and confirm the old employee session is rejected on the next protected request. The audit view should show the account actions with no passwords or tokens. Refresh the browser to check that an active session survives a reload. To run the scripted API and database checks, use `npm run test:backend` against a dedicated development or test database after setup and API startup. The script creates and deletes test employees and leaves their audit records.

## Verification recorded for this milestone

- Vite production compilation completed in memory.
- The account smoke test passed against an isolated PostgreSQL 16 container. It covered login, role enforcement, session expiry, password updates, revocation, CSRF rejection, employee CRUD and audit events.
- A local SMTP test received the registered admin's message and verified generic responses, single-use reset, revocation of the old session and login with the new password. The test used a disposable database and a local email sink. Verify the chosen production SMTP provider separately.


## Coordinate the next work

| Owner | Next work |
| --- | --- |
| A | Verify delivery from the configured SMTP provider. Coordinate approved retail browse and form configuration with B. Connect the dashboard to the reviewed analytics projection and verify shared metric definitions. Finish deployment and production recovery evidence, track work on the team board, and integrate B and C. |
| B | Prepare the retail schema, seed data and mappings, and provide the MCP server and SQL policy tests. Coordinate any changes to the app account schema with A. |
| C | Supply the assistant service contract, provider settings and AI implementation. Coordinate dataset identity and mapping version with A and B. |
| D | Connect and test the remaining portal views and reporting against A's APIs. Verify account workflows in the supported browsers. |

The local PostgreSQL container is for application development. Before deployment, use dedicated least-privilege credentials, serve the frontend and API on a shared HTTPS origin, configure proxy trust deliberately if needed, and replace the per-process login limiter with a shared limiter for multi-instance deployments. SMTP delivery verification, mapped retail operations, production deployment and recovery rehearsals are pending.

See [Agent continuation guide](backend-agent-handoff.md) for file ownership, endpoint contracts, and integration boundaries.

## Retail browsing progress

The existing Retail Data screen now calls Express for paginated records and filtered CSV. Both roles use the same approved view and permitted columns. The screen shows dataset identity, mapping version, applied filters and unavailable states. Follow the [browse adapter contract](../database/README.md#browse-adapter-for-member-a) when Member B delivers the approved view. CSV exports are capped at 5,000 records and include dataset identity, version, generation time, filters, and a status column. Spreadsheet formula triggers are escaped.

The actual retail dataset still awaits approved configuration from B.


## Retail forms progress

The admin screen loads forms from the approved configuration, opens a record by ID, and adds or updates configured values. The API applies role checks and field, type and relationship validation, rejects stale revisions, and writes the corresponding audit event in the same retail transaction. Both audit sources are available in the admin audit screen.

Follow the [approved forms contract](../database/README.md#approved-retail-write-forms) for production configuration. Confirm the real operational tables, editable fields, lookup views and writer grants with Member B. The test configuration is disposable.

## Dashboard and report progress

The Dashboard screen now uses the approved analytics projection for KPI cards, monthly trends, country bars, and top products. A PDF download uses the same filters and backend calculation path. Distinct sale orders and separate return transactions follow the SRS definitions. Missing returns disable dependent metrics, and zero orders leave average order value unavailable.

See the [approved analytics projection contract](../database/README.md#approved-analytics-projection). Connect the real dataset after B approves the projection and metric rules. Browser acceptance and the performance target are pending.

## Safe configuration switching progress

The single-process Express API can now activate an operator-approved profile by file command. It validates the browse view and any configured analytics and forms modules before switching all three together. Invalid candidates preserve the last active profile. Requests already in progress use the original configuration, and the frontend refreshes the current view and displays a notice when the generation changes.

Use the [runtime activation runbook](../database/README.md#runtime-activation-for-the-express-api) for activation and rollback. Final handoff still requires real mapping approval, browser and performance acceptance, deployment and restore evidence, and integration with B and C.

## Backup and restore progress

The optional Compose backup worker takes an application archive every 24 hours and keeps seven days of archives. A manual one-shot archive is available before major changes. The verification command restores into a disposable database and checks durable accounts and business audit entries while leaving old sessions and recovery tokens out of the restore.

Follow the [backup and restore runbook](../database/README.md#application-backup-and-restore). The Compose configuration and isolated PostgreSQL restore are verified with test data. Production evidence, protected off-host storage, retail database recovery and agreed recovery targets remain release work.
