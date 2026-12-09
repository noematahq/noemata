# Contributing to the Codex integration

The integration has unit coverage for detection, collection, identity, and managed OpenTelemetry configuration. It also includes live-data semantic views and online frame validation.

## Unit tests

Run the Codex unit tests without Docker:

```bash
pnpm test:run packages/integrations/codex --reporter=dot
```

The tests cover binary detection, `CODEX_HOME` resolution, filelog shape, rollout filename parsing, service and session normalization, identity extraction, and surgical replacement of the `[otel]` tables.

## Collector configuration

The dynamic `config.toml` must keep top-level keys before table headers. Codex otherwise parses a later top-level key as part of the preceding TOML table. Configure logs with `[otel.exporter.otlp-http]` and metrics with `[otel.metrics_exporter.otlp-http]`, using the complete `/v1/logs` and `/v1/metrics` paths. The production integration does not enable a trace exporter.

## Frame validation

Run `pnpm all` to reinstall the pack into the development projects and validate it statically. Then use the worktree stack and validate these routes online:

- `@codex` and its `usage`, `work`, `extensibility`, and `reliability` sections;
- `@codex/threads` and every tab under `@codex/threads/{SessionId}`;
- `@codex/tools` and `@codex/tools/{ToolName}`;
- `@codex/mcp/servers` and `@codex/mcp/servers/{McpServerName}`;
- `@codex/skills` and `@codex/skills/{SkillName}`.

Use explicit route parameters when automatic sampling finds no value. Verify every new Codex field against current live data before adding it to a view, then update `frames/README.md`.
