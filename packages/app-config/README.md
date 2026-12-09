# @noemata/app-config

Defines and loads application configuration for commands and servers. Portable schemas and browser worker-pool defaults live under `src/shared/`. Filesystem defaults, file discovery, and loading live under `src/server/`.

## Responsibilities

- Discover workspace config files and project server config files through `config_files.ts`.
- Read JSON/YAML files and inline config layers through `load/load_config_sources.ts`.
- Resolve `NOEMATA_*` variables against schemas, including authored `snake_case` keys and open maps.
- Layer defaults, files, and environment overrides. Later sources win; environment overrides win over files.
- Define application, API-server, database, authentication, tenancy, resource, worker, and workflow configuration under `src/shared/config/`.
- Provide application defaults through `defaults.ts`, including repository-relative data paths.
- Resolve parsed layers through `load/resolve_app_config.ts` with explicit `layers`, `env`, and `logger` inputs. Precedence is defaults, ordered layers, instance-identity environment aliases, then schema-addressed environment overrides.
- Load files through `load/load.ts`, which delegates to the same resolver. Its `env` is required: process hosts pass `process.env`, while isolated callers can pass an empty object or a selected environment.
- Load the telemetry section through `load/load_server_telemetry_config.ts` without loading the full application schema graph.
- Redact configuration secrets before logging through `load/redact_config.ts`.
- Apply browser SQL worker-pool defaults through `browser_worker_pool_config.ts` for page bootstrap and browser startup.

## Boundaries

Keep argument parsing, help, readiness, and process startup in [app-bootstrap](../app-bootstrap/README.md). Keep telemetry schemas, defaults, and resolution of parsed layers in [telemetry](../telemetry/README.md). Generic schema-aware merging belongs in [tinyschema](../tinyschema/README.md).

API contracts and shared wire models belong in [specs](../specs/README.md). Configuration schemas reuse API credential, agent-model, and query-settings definitions from that package. Repository root discovery comes from [workspace](../workspace/README.md). Database clients, API handlers, deployment reconciliation, and service management belong to their consuming packages.

Import portable schemas and types through `@noemata/app-config/config/*.ts`. Import server defaults through `@noemata/app-config/defaults.ts` and file loading through `@noemata/app-config/load/load.ts`. Shared schemas must not import server loaders or filesystem defaults.

File loading and merging do not perform full application configuration validation; consumers validate the settings they use.
