# @noemata/noemata-api

Constructs Noemata's HTTP API and optional browser page routes.

## Responsibilities

- Register authentication, sessions, workspace, query, agent, and workflow inspection routes under `src/server/api/`.
- Adapt API contracts to Fastify routes, typed handlers, and request validation under `src/server/fastify/`.
- Serve page bootstrap data when a caller supplies an app shell under `src/server/bootstrap/`.
- Define the browser startup payload and its global key under `src/shared/bootstrap/bootstrap_data.ts`.
- Proxy browser telemetry to the configured collector under `src/server/otlp/`.
- Configure HTTP compression, TLS, request tracing, and error responses.

## Lifecycle and boundaries

Call `createAPIServer` with a [deployment](../deployment/README.md) runtime, logger, and `appShell`. Pass `appShell: null` for an API with no browser pages. The factory starts shared deployment reconciliation and performs API session checks. It returns a Fastify instance; the caller registers assets if needed, starts listening, and calls `close()` on shutdown.

Closing the API ends its requests and change streams. The caller disposes the shared deployment after all components stop. API construction does not start the [scheduler](../noemata-scheduler/README.md).

API contracts and wire models belong in [specs](../specs/README.md). HTTP transport belongs in [api-client](../api-client/README.md). Working-directory API adapters belong in [cwd-api-client](../cwd-api-client/README.md). Shared DB channels, storage, and watchers belong in `deployment`. Browser rendering, static assets, and process composition belong in [noemata-app](../../apps/noemata-app/README.md). Keep this package independent of the app and scheduler packages.

## Entry points and checks

Import `@noemata/noemata-api/api/create_api_server.ts` for server construction and `@noemata/noemata-api/fastify/*.ts` for contract adapters. Browser consumers import `@noemata/noemata-api/bootstrap/bootstrap_data.ts` for the shared payload and key. This module has no server runtime imports. There is no process entry point or startup side effect.

Run `pnpm all` and `pnpm test:run packages/noemata-api --reporter=dot` from the repository root. Tool invocations and caches remain workspace-wide.
