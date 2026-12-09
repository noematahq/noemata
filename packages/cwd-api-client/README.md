# @noemata/cwd-api-client

Adapts the Noemata working-directory API to working-directory interfaces.

## Responsibilities

- Implement readable and writable HTTP file layers over the typed API client.
- Track revision pins and define the cache interface for revision trees.
- Convert file contents and typed file errors to and from API wire models.

## Boundaries

Source lives under `src/shared/` and supports browser and server consumers.

Client means a consumer of the working-directory API. Browser, server, and CLI consumers may use these adapters. API handlers reuse the wire conversions.

Working-directory and file-layer abstractions belong in `cwd`. API contracts belong in [specs](../specs/README.md). HTTP transport belongs in [api-client](../api-client/README.md); callers provide the typed client to file layers. React providers and browser persistence belong in `noemata-app`. DB contracts belong in [client](../client/README.md).

Keep database implementations, HTTP handlers, browser persistence, and process startup out of this package.

## Checks

Run `pnpm all` and `pnpm test:run packages/cwd-api-client --reporter=dot` from the repository root.
