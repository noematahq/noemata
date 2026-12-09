# @noemata/client

Defines database connection, authentication, target, and storage contracts.

## Responsibilities

- Define DB channels and connections shared by database consumers and implementations.
- Define database authentication and target selection.
- Define table schemas, typed CRUD interfaces, and storage errors.

## Boundaries

Source lives under `src/shared/` and supports browser and server consumers.

Concrete database I/O belongs in `clickhouse`. Deployment channel construction and resource lifetimes belong in `deployment`. HTTP transport belongs in [api-client](../api-client/README.md). Working-directory API adapters belong in [cwd-api-client](../cwd-api-client/README.md).

Keep HTTP requests, browser configuration, API handlers, and process startup out of this package.

## Checks

Run `pnpm all` from the repository root. Validate implementations with `pnpm test:run packages/clickhouse --reporter=dot`.
