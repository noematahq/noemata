# @noemata/noemata-app

Provides the browser application, UI assets, and the host process distributed by the Noemata CLI.

## Responsibilities

- Render the browser application under `src/browser/`.
- Serve Vite assets in development and bundled assets in production under `src/server/assets/`.
- Compose the HTTP API and workflow scheduler under `src/server/serve.ts`.
- Bundle the browser application, server, and workers for the CLI distribution.

## Components and boundaries

`api.server.enabled` controls the API, browser pages, and asset server. `workflows.enabled` controls background scheduling. Either component can run independently. The host allocates shared [deployment](../../packages/deployment/README.md) resources, creates worker pools for scheduler execution, and disposes components before shared resources. Startup failure cleans up components that already started.

HTTP implementation and the shared page bootstrap payload belong in [noemata-api](../../packages/noemata-api/README.md). Scheduler assembly belongs in [noemata-scheduler](../../packages/noemata-scheduler/README.md). HTTP transport belongs in [api-client](../../packages/api-client/README.md). Working-directory API adapters belong in [cwd-api-client](../../packages/cwd-api-client/README.md). API contracts belong in [specs](../../packages/specs/README.md).

Application config loading belongs in [app-config](../../packages/app-config/README.md). Command/server startup belongs in [app-bootstrap](../../packages/app-bootstrap/README.md). Repository checks, generators, and development service management belong in [dev-cli](../dev-cli/README.md).

## Checks

Run `pnpm all` and `pnpm test:run apps/noemata-app packages/noemata-api packages/noemata-scheduler --reporter=dot` from the repository root.
