# @noemata/api-client

Implements typed HTTP requests and server-sent event transport for API consumers.

## Responsibilities

- Create an HTTP client from a `ky` instance and an OpenAPI contract.
- Encode request paths, query parameters, and JSON bodies.
- Decode JSON, binary, Arrow, and streamed responses and report HTTP errors. Set `accept` to `application/vnd.apache.arrow.stream` to request Arrow bytes; the response's `data` is an `ArrayBuffer`.
- Read and format server-sent events; API producers reuse the event formatter.

## Boundaries

Source lives under `src/shared/` and supports browser and server consumers.

Client means a consumer of an API. Browser, server, and CLI consumers may use this package. Noemata API contracts belong in [specs](../specs/README.md). Working-directory API adapters belong in [cwd-api-client](../cwd-api-client/README.md). DB contracts belong in [client](../client/README.md).

Keep domain adapters, DB access, worker configuration, and process startup out of this package.

## Request lifetime

Request options accept `signal`, `timeout` (milliseconds or `false`), and `retry` (maximum attempts after the first). Omitted transport options retain the supplied `ky` instance's defaults. Use `retry: 0` for mutations that must not be replayed. Pair `timeout: false` with a caller-owned signal for long operations.

## Checks

Run `pnpm all` and `pnpm test:run packages/api-client --reporter=dot` from the repository root.
