# noemata collect

`noemata collect` manages a local [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) that ingests telemetry from the host and exports it to your database.

It scans the machine, generates a tailored Collector config, and keeps a single managed collector process running — with lifecycle commands (`status`, `stop`) and drift detection so repeat invocations are idempotent.

## Quick start

```bash
# Interactive: detect → install → select → configure → start (Ctrl-C stops)
noemata collect

# Non-interactive: accept all detected integrations + default endpoint
noemata collect --yes

# Start in the background and detach
noemata collect --yes --detach

# Generate collector.yml but don't start the collector
noemata collect --config-only

# Force regeneration of the config (re-runs detect/select/endpoint prompts)
noemata collect --reconfigure

# Override the ClickHouse endpoint without being prompted
noemata collect --yes --endpoint tcp://clickhouse.internal:9000

# Lifecycle
noemata collect status
noemata collect stop
```

The working directory is resolved automatically (see the [CLI README](../../README.md#working-directory)); if none is found, the init wizard runs first. `collector.yml` is written next to `noemata.yml`.

## Flags

| Flag                 | Short | Purpose                                                                       |
| -------------------- | ----- | ----------------------------------------------------------------------------- |
| `--workspace <path>` | `-w`  | Explicit working directory                                                    |
| `--yes`              | `-y`  | Non-interactive: all detected integrations + defaults, auto-accept file edits |
| `--detach`           | `-d`  | Start the collector in the background; exit as soon as it's up                |
| `--reconfigure`      |       | Re-run the interactive flow even if `collector.yml` already exists            |
| `--endpoint <url>`   |       | Override the ClickHouse native TCP endpoint (skips the prompt)                |
| `--config-only`      |       | Write the config but don't start the collector                                |

## How it works

```
┌──────────────┐       ┌───────────────────┐       ┌──────────────┐
│ collector.yml│──yes─▶│ Skip detect/       │──┐    │ Detect       │
│ exists?      │       │ select/endpoint    │  │    │ integrations │
└──────────────┘       │ (reuse file)       │  │    └──────┬───────┘
        │ no            └───────────────────┘  │           │
        ▼                                      │           ▼
┌──────────────┐                               │    ┌──────────────┐
│ Run full     │◀──────────────────────────────┘    │ Ensure       │
│ interactive  │                                    │ otelcol-     │
│ flow (detect │                                    │ contrib      │
│  → select →  │                                    └──────┬───────┘
│  endpoint →  │                                           │
│  confirm)    │                                           ▼
└──────┬───────┘                                    ┌──────────────┐
       │                                            │ Apply pending│
       ▼                                            │ file edits   │
┌──────────────┐                                    │ (settings.   │
│ Generate     │                                    │  json, etc.) │
│ collector.yml│                                    └──────┬───────┘
└──────┬───────┘                                           │
       │             ┌────────────────────────────────────┘
       ▼             ▼
┌──────────────────────────────┐
│ Check ~/.noemata/run/ state  │
│  ▸ running + same config?    │
│    → log + exit              │
│  ▸ running + different?      │
│    → restart                 │
│  ▸ stale PID or not running  │
│    → start fresh             │
└──────┬───────────────────────┘
       │
       ▼
┌──────────────────────────────┐
│ --detach? start background   │
│ else run in foreground       │
└──────────────────────────────┘
```

Per-step notes:

1. **Detect** — every integration's `detect()` runs in parallel (binary on PATH, log directories, HTTP endpoints).
2. **Install** — if no `otelcol-contrib` is found, offers the scripted binary install (default, resolves the latest version from GitHub releases and extracts to `~/.noemata/bin/`), Homebrew, or Docker.
3. **Select** — grouped multi-select; `--yes` accepts all detected integrations.
4. **Endpoint** — reads ClickHouse connection from the workspace's `noemata.yml`, or uses `--endpoint` / prompts.
5. **Confirm** — summary; skipped with `--yes`.
6. **Generate** — assembles `collector.yml`: always-on OTLP receiver (gRPC 4317, HTTP 4318), per-integration receivers + processors, per-integration pipelines named `{signal}/{integration}` so each integration can attach its own `resource` processor (e.g. to inject `service.name`), and the ClickHouse exporter.
7. **Apply file edits** — each integration can propose edits to files outside the project (e.g. Claude Code's `~/.claude/settings.json`). Under `--yes` they're auto-accepted; interactively each is shown with a preview and a prompt.
8. **Start** — foreground (`stdio: 'inherit'`, Ctrl-C stops) or detached. Managed lifecycle in `~/.noemata/run/`.

## Managed lifecycle

State lives under `~/.noemata/run/`:

| File                      | Purpose                                                       |
| ------------------------- | ------------------------------------------------------------- |
| `collector.pid`           | PID of the running collector (cleared via `child.on('exit')`) |
| `collector.meta.json`     | Mode (binary/docker), binary path, config path, start time    |
| `collector.config.sha256` | Hash of the config the current instance was started with      |
| `collector.log`           | stdout+stderr when running detached                           |

On each invocation:

- If a running collector is detected and its config hash + path match, `collect` logs and exits — no restart, idempotent.
- If the hash or path differs, the old instance is stopped (SIGTERM → poll 10s → SIGKILL) and a new one is started.
- Stale PID files (process no longer alive) are cleaned up silently.

`collect stop` and `collect status` read the same state files.

The managed binary (when installed via the scripted downloader) lives at `~/.noemata/bin/otelcol-contrib`.

## OTLP receiver

The generated config always includes an OTLP receiver on:

- **gRPC** — `127.0.0.1:4317`
- **HTTP** — `127.0.0.1:4318`

Any OTLP-speaking app on the same host can push telemetry to these endpoints without any integration-specific setup. Point your app's `OTEL_EXPORTER_OTLP_ENDPOINT` to `http://localhost:4318`.

No CORS is configured: the Noemata UI exports through the server's same-origin `/internal/otlp` proxy, so allowing cross-origin exports here would only let any page the user visits write into their database. A browser app that must export straight to the collector can add `receivers.otlp.protocols.http.cors` under `config/collector/overrides/`, scoped to its own origin.

## Integrations

The integrations the CLI ships are one package, [`packages/integrations/`](../../../../packages/integrations/) (`@noemata/integrations`), whose `package.json` lists each of them by id with what it ships. Each integration probes for the software it observes and contributes collector configuration and edits to user-owned config files. [`src/integrations/vendored.ts`](../integrations/vendored.ts) imports their entry modules into the CLI.

### Coding — CLI

| Integration                                                   | Signals               | Description                                                                                                 |
| ------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Claude Code](../../../../packages/integrations/claude_code/) | Logs, Metrics, Traces | Session transcripts via `file_log` + native OTLP telemetry (env edits applied to `~/.claude/settings.json`) |
| [Codex](../../../../packages/integrations/codex/)             | Logs, Metrics         | Session transcripts via `file_log` + native OTLP telemetry                                                  |

### Databases

| Integration                                                 | Signals       | Description                                         |
| ----------------------------------------------------------- | ------------- | --------------------------------------------------- |
| [ClickHouse](../../../../packages/integrations/clickhouse/) | Logs, Metrics | Prometheus metrics and system-table self-monitoring |

### Host

| Integration                                                    | Signals | Description                                                                             |
| -------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------- |
| [Host Metrics](../../../../packages/integrations/hostmetrics/) | Metrics | CPU, memory, disk, filesystem, network, load, paging, processes, per-process. No frames |

### Containers

[Docker](../../../../packages/integration-docker/) is published as `@noemata/integration-docker` rather than shipped with the CLI; a project installs it with `noemata integration add @noemata/integration-docker`.

### Platform

| Integration                                                         | Signals               | Description                                                   |
| ------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------- |
| [Noemata](../../../../packages/integrations/noemata/)               | None                  | Required product docs, skills, and self-monitoring            |
| [OpenTelemetry](../../../../packages/integrations/opentelemetry/)   | Logs, Metrics, Traces | Required semantic layer and shared dashboards, hosts included |
| [OTel Collector](../../../../packages/integrations/otel_collector/) | Logs, Metrics         | Optional managed-collector health dashboards                  |

## Adding an integration

See [`packages/integrations/CONTRIBUTING.md`](../../../../packages/integrations/CONTRIBUTING.md) for the package layout, the manifest, the testing conventions, and the rules around `pipelines` (authoritative — there is no implicit signal fallback) and `quotedString()` (wrap YAML-ambiguous scalars so the collector sees a real string).
