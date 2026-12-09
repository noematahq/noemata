# @noemata/specs

Defines Noemata's API contracts and the types used by its typed client.

## Responsibilities

- Describe API operations, request parameters, payloads, and responses under `src/shared/api/`.
- Derive `APIClient` from `APISpec` through `api/api_client.ts` using `@noemata/tinyschema/oats`.
- Define host-independent command specs under `src/shared/commands/`.
- Define shared wire models and session constants under `src/shared/model/`.

Agent model options and ClickHouse query settings are wire models returned by the auth-context API. Configuration schemas reuse their definitions from `model/agent/model_option.ts` and `model/db/clickhouse_query_settings.ts`.

## Boundaries

Application configuration schemas, defaults, file discovery, environment parsing, layering, and redaction belong in [app-config](../app-config/README.md). Configuration schemas may reuse API wire models; API contracts must not depend on application configuration.

HTTP server construction, route handlers, page bootstrap data, and Fastify contract adapters belong in [noemata-api](../noemata-api/README.md). HTTP transport belongs in [api-client](../api-client/README.md). Working-directory API adapters belong in [cwd-api-client](../cwd-api-client/README.md). Command/server startup belongs in [app-bootstrap](../app-bootstrap/README.md).

Telemetry schemas and defaults belong in [telemetry](../telemetry/README.md). Generic schema construction, validation, and OpenAPI typing belong in [tinyschema](../tinyschema/README.md).

## Entry points

- Import API contracts and client types through `@noemata/specs/api/*.ts`.
- Import command specs through `@noemata/specs/commands/*.ts`.
- Import shared models through `@noemata/specs/model/*.ts`.

Keep new exports tied to an API or command contract. Runtime services, telemetry helpers, repository tooling, and application configuration have their own owners.
