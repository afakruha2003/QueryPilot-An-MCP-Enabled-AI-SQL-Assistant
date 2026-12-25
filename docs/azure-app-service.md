# Deploy QueryPilot to Azure App Service

QueryPilot is a Node.js monorepo. The Express app serves both the API and the built React frontend; it also starts the MCP server as a local child process for assistant requests. Use one Linux App Service with Node.js 22 or newer.

## Before deploying

- Use an Azure PostgreSQL database reachable from App Service. The local Docker Compose database is not available to Azure.
- Prepare and approve the retail browse and MCP mapping configuration and use restricted database credentials. The checked-in default mapping is draft, so the assistant correctly stays unavailable until an approved profile is configured.
- Keep `DATABASE_URL`, `RETAIL_READ_DATABASE_URL`, `MCP_DATABASE_URL`, and `GEMINI_API_KEY` in App Service environment settings. Do not commit them or put them in a workflow file.
- Create the app tables and initial administrator once against the Azure app database. Run `npm run setup:backend` from a trusted local environment configured for that database, then remove the bootstrap password from the environment.

## App Service configuration

Create a **Web App** with Linux and Node.js 22 or newer. Deploy the repository root, not the `frontend` directory. For build automation, set `SCM_DO_BUILD_DURING_DEPLOYMENT=true` and `NPM_CONFIG_PRODUCTION=false` so Oryx can install the frontend build tools and run the root build. Oryx runs `npm run build` and then `npm run build:azure`; the latter installs the separate MCP server dependencies.

Set these App Service environment settings:

| Setting | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `FRONTEND_ORIGIN` | `https://<your-app-name>.azurewebsites.net` |
| `DATABASE_URL` | Secret connection string for the QueryPilot application database |
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | `true` |
| `NPM_CONFIG_PRODUCTION` | `false` |

Use **Configuration / Environment variables** for secrets. Add the retail and AI settings only after the approved dataset profile and credentials are ready. App Service supplies `PORT`; the start script listens on it. The root `npm start` command starts Express and serves `frontend/dist` over the same HTTPS origin.

After deployment, open `/api/health`. A healthy response requires the application schema and database connection to be ready. Then sign in and check the core app. The AI assistant also requires an approved retail mapping, its MCP database credential, and `GEMINI_API_KEY`; deployment alone does not activate it.

## GitHub deployment

Connect the App Service Deployment Center to the repository and branch you control. This workspace's current content matches the upstream `main`; the local branch rename is not a GitHub branch and does not need to be pushed. If deploying from your own fork, select the branch that contains these Azure preparation commits.

Official references: [Configure Node.js apps in Azure App Service](https://learn.microsoft.com/en-us/azure/app-service/configure-language-nodejs) and [Deploy to App Service using GitHub Actions](https://learn.microsoft.com/en-us/azure/app-service/deploy-github-actions).
