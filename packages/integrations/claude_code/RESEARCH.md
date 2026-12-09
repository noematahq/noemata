# Claude Code — research

Research for ingesting Claude Code telemetry into the OpenTelemetry Collector. Claude Code has TWO complementary surfaces:

1. **Native OTel export** — `OTEL_*` env vars make Claude Code emit metrics, logs (events), and (beta) traces via OTLP directly. Preferred path.
2. **Local JSONL transcripts** — Claude Code writes session transcripts to `~/.claude/projects/...`. Richer than native, but schema is undocumented.

Primary docs: [Monitoring usage](https://docs.claude.com/en/docs/claude-code/monitoring-usage), [Settings](https://code.claude.com/docs/en/settings).

## Detection surface

### Binary discovery

Probe in order (stop at first match):

| Source         | Path                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------- |
| npm global     | `~/.npm-global/bin/claude`, `~/.local/share/npm/bin/claude`, `$(npm config get prefix)/bin/claude` |
| Homebrew macOS | `/opt/homebrew/bin/claude` (AS) / `/usr/local/bin/claude` (Intel)                                  |
| Linux          | `/usr/local/bin/claude`, `~/.local/bin/claude`, `mise`/`asdf` shims                                |
| Docker         | image `ghcr.io/anthropics/claude-code` (don't rely on; host binary is primary)                     |
| Windows        | `%LOCALAPPDATA%\Programs\claude\claude.exe`, `%APPDATA%\npm\claude.cmd`                            |

Resolve symlinks with `which -a claude` + `readlink -f`. Record version via `claude --version` → `1.x.y (Claude Code)`. Telemetry schema is keyed to CLI version.

### Config location

`~/.claude/` is the user-scope directory. Relevant paths:

| Path                                         | Purpose                                                      |
| -------------------------------------------- | ------------------------------------------------------------ |
| `~/.claude/settings.json`                    | User scope; includes an `env` block auto-applied per session |
| `~/.claude/settings.local.json`              | Per-user local override (not git-tracked)                    |
| `~/.claude/projects/<sanitized-cwd>/*.jsonl` | Session transcripts (append-only JSONL)                      |
| `~/.claude/projects/<sanitized-cwd>/<uuid>/` | Per-session sidecar dir (file-history snapshots, etc.)       |
| `~/.claude/plans/`                           | Plan markdown docs                                           |
| `~/.claude/sessions/`                        | Internal session state                                       |
| `~/.claude/telemetry/`                       | Local disk buffer — don't read, internal                     |
| `~/.claude/history.jsonl`                    | Cross-session prompt history (different schema)              |
| `~/.claude/.credentials.json`                | OAuth credentials — **do NOT read**; only stat for existence |
| `~/.claude.json`                             | MCP server config, per-project trust, OAuth session pointers |

**Managed settings** (fleet/admin-enforced):

- macOS: `/Library/Application Support/ClaudeCode/managed-settings.json`
- Linux/WSL: `/etc/claude-code/managed-settings.json`
- Both support drop-in dirs `managed-settings.d/`. Managed `env` **overrides user `env`** — a user-scope write may be a no-op on managed fleets.

### Telemetry-enabled detection

Distinct from "binary present". Check:

1. Live shell env: `CLAUDE_CODE_ENABLE_TELEMETRY == "1"` AND at least one `OTEL_*_EXPORTER` set.
2. Parse `~/.claude/settings.json`'s `env` object + all managed settings files. Managed `env` wins.
3. Effective state: union of shell env + settings-file envs, with managed > CLI args > local > project > user precedence.

### Transcript discovery

`~/.claude/projects/` contains one dir per project (cwd with `/` → `-`). Each project dir contains `<session-uuid>.jsonl` files. "Has recently been used" heuristic:

```sh
find ~/.claude/projects -name '*.jsonl' -mtime -30 -type f | head -1
```

Files older than `cleanupPeriodDays` (default 30) are garbage-collected at startup.

### Anti-false-positive rules

- Binary found ≠ telemetry enabled. Report both independently.
- Transcripts present ≠ Claude Code installed now. User may have uninstalled but transcripts remain.
- Check `version` field in a recent JSONL envelope to confirm continued active usage.

## Emitted data schema — native OTel export

### Required env vars (set by user or via `settings.json.env`)

```
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_METRICS_EXPORTER=otlp          # also: prometheus | console | none
OTEL_LOGS_EXPORTER=otlp             # also: console | none
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf  # or grpc | http/json
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318   # HTTP; 4317 for gRPC
```

Optional:

```
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"
OTEL_METRIC_EXPORT_INTERVAL=10000        # default 60000
OTEL_LOGS_EXPORT_INTERVAL=5000           # default 5000
OTEL_RESOURCE_ATTRIBUTES="service.instance.id=...,team.id=..."
# traces (beta)
CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1
OTEL_TRACES_EXPORTER=otlp
```

Signal-specific overrides: `OTEL_EXPORTER_OTLP_{METRICS,LOGS,TRACES}_{PROTOCOL,ENDPOINT}`. mTLS via `OTEL_EXPORTER_OTLP_*_CLIENT_KEY|CLIENT_CERTIFICATE`. Default metric temporality: `delta` (`OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`).

### Content-redaction toggles (default off)

Verified against the v2.1.228 bundle.

- `OTEL_LOG_USER_PROMPTS=1` — user prompt text in `user_prompt` events; also the `system_prompt` event, `system_prompt_preview`, `user_system_prompt`, `new_context`, `system_reminders` and `response.model_output` on spans. Closing it costs no metadata: the hashes, lengths and counts are emitted either way.
- `OTEL_LOG_ASSISTANT_RESPONSES` — tri-state (`bool | undefined`). The `assistant_response` event reads `assistantResponses ?? userPrompts`, so unset it follows the prompts gate and an explicit `1` overrides it.
- `OTEL_LOG_TOOL_DETAILS=1` — Bash/MCP/Skill tool params **and the custom names**: without it `skill.name` → `custom_skill`, `agent_type` → `custom`, `mcp_server_connection.server_name` and `plugin.name` are dropped, and slash `command_name` collapses to its source. `tool_name` itself always survives, but MCP tools are always reported as `mcp_tool`.
- `OTEL_LOG_TOOL_CONTENT=1` — tool input/output in span events (requires tracing)
- `OTEL_LOG_RAW_API_BODIES=1` — full Messages API bodies as `api_request_body`/`api_response_body` log events. `file:<dir>` routes them to disk instead of telemetry, out of reach of any collector transform.
- `ENABLE_BETA_TRACING_DETAILED` is a content gate too — `tools` (full tool schemas) and `hook_definitions` sit outside the `OTEL_LOG_*` gates — but it also produces the `claude_code.hook` span and the prompt/tool hashes. It is inert without `BETA_TRACING_ENDPOINT`, and when both are set it reroutes logs **and** traces to that endpoint only.
- Content attributes truncate at `min(CLAUDE_CODE_OTEL_CONTENT_MAX_LENGTH ?? 61440, OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT, OTEL_LOGRECORD_…, OTEL_SPAN_…)`.
- Values are parsed as booleans: only `1`/`true`/`yes`/`on` count as on.

### Cardinality controls

- `OTEL_METRICS_INCLUDE_SESSION_ID` (default true)
- `OTEL_METRICS_INCLUDE_VERSION` (default false)
- `OTEL_METRICS_INCLUDE_ACCOUNT_UUID` (default true)

### Resource attributes (always present)

`service.name=claude-code`, `service.version`, `os.type`, `os.version`, `host.arch`, `wsl.version` (Windows only). Meter name: `com.anthropic.claude_code`.

### Standard attributes on all metrics/events

`session.id`, `app.version` (opt-in), `organization.id`, `user.account_uuid`, `user.account_id` (e.g. `user_01BW…`), `user.id` (anon device install id), `user.email` (OAuth only), `terminal.type` (`iTerm.app`/`vscode`/`cursor`/`tmux`/…).

### Metrics

All counters unless noted. Authoritative source: [Monitoring usage](https://docs.claude.com/en/docs/claude-code/monitoring-usage).

| Name                                  | Unit   | Extra attrs                                                                                       |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------- |
| `claude_code.session.count`           | count  | —                                                                                                 |
| `claude_code.lines_of_code.count`     | count  | `type` ∈ `added`/`removed`                                                                        |
| `claude_code.pull_request.count`      | count  | —                                                                                                 |
| `claude_code.commit.count`            | count  | —                                                                                                 |
| `claude_code.cost.usage`              | USD    | `model`                                                                                           |
| `claude_code.token.usage`             | tokens | `type` ∈ `input`/`output`/`cacheRead`/`cacheCreation`, `model`                                    |
| `claude_code.code_edit_tool.decision` | count  | `tool_name` ∈ `Edit`/`Write`/`NotebookEdit`, `decision` ∈ `accept`/`reject`, `source`, `language` |
| `claude_code.active_time.total`       | s      | `type` ∈ `user`/`cli`                                                                             |

### Events (OTel logs signal)

Emitted only when `OTEL_LOGS_EXPORTER` is set. Every event carries standard attrs plus `event.name`, `event.timestamp` (ISO 8601), `event.sequence` (monotonic per session), `prompt.id` (UUID v4 correlating all events from one user prompt — not on metrics).

| Event                           | Notable attrs                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claude_code.user_prompt`       | `prompt_length`, `prompt` (redacted unless `OTEL_LOG_USER_PROMPTS=1`)                                                                                                                                  |
| `claude_code.tool_result`       | `tool_name`, `success`, `duration_ms`, `error`, `decision_type`, `decision_source`, `tool_result_size_bytes`, `mcp_server_scope`, `tool_parameters`/`tool_input` (only with `OTEL_LOG_TOOL_DETAILS=1`) |
| `claude_code.api_request`       | `model`, `cost_usd`, `duration_ms`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `request_id`, `speed` ∈ `fast`/`normal`                                             |
| `claude_code.api_error`         | `model`, `error`, `status_code`, `duration_ms`, `attempt`, `request_id`, `speed`                                                                                                                       |
| `claude_code.api_request_body`  | Only with `OTEL_LOG_RAW_API_BODIES=1`. `body` (60 KB trunc), `body_length`, `body_truncated`, `model`, `query_source`                                                                                  |
| `claude_code.api_response_body` | Same shape + `request_id`                                                                                                                                                                              |
| `claude_code.tool_decision`     | `tool_name`, `decision`, `source`                                                                                                                                                                      |
| `claude_code.plugin_installed`  | `plugin.name`, `plugin.version`, `marketplace.name`, `marketplace.is_official`, `install.trigger`                                                                                                      |
| `claude_code.skill_activated`   | `skill.name`, `skill.source`, `plugin.name`, `marketplace.name`                                                                                                                                        |

`claude_code.api_error` is the **terminal** retry event — intermediate retries are silent; `attempt` reports how many were tried (default max 10 via `CLAUDE_CODE_MAX_RETRIES`).

### Traces (beta)

Off by default. Enable with `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` + `OTEL_TRACES_EXPORTER=otlp`. Spans link user prompts → API calls → tool executions. Claude Code:

- Injects `TRACEPARENT` into Bash/PowerShell subprocesses so scripts can parent spans under the active tool span.
- In `-p` non-interactive / Agent SDK mode, _reads_ inbound `TRACEPARENT`/`TRACESTATE` so a CI caller's trace encloses the session. Interactive mode ignores inbound to avoid leakage.

Default span-event content is redacted (prompt text, tool input, tool content) — flip the `OTEL_LOG_*` toggles to include them.

## Emitted data schema — JSONL transcripts

Each line in `~/.claude/projects/<sanitized-cwd>/<session-uuid>.jsonl` is a JSON object. Schema is **undocumented** and drifts between CLI versions — record the envelope's `version` on every parsed row.

Common envelope fields:

- `type` — `user` | `assistant` | `system` | `tool_result` | `summary` | `result` | `file-history-snapshot`
- `uuid` — v4, this record's id
- `parentUuid` — id of the record this replies to. Forms a DAG (branching after edits/rewinds), not a chain
- `timestamp` — ISO 8601 UTC
- `sessionId` — v4, matches filename stem
- `cwd` — absolute working directory at emit time
- `version` — Claude Code CLI version
- `gitBranch` — current branch at emit time (may be empty)
- `isSidechain` — boolean; true for subagent/sidechain rows
- `userType` — `external` for real users
- `requestId` — Anthropic API request id (assistant + some tool_result rows), `req_011…`
- `message` — payload; shape depends on `type`:
  - `user` → `{ role: "user", content: string | Array<{type:"text"|"tool_result", ...}> }`
  - `assistant` → `{ role:"assistant", model, content: Array<{type:"text"|"tool_use"|"thinking", ...}>, usage: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, ... } }`
  - `system` → initial system prompt + tool definitions
- `toolUseResult` — sibling to `message` on tool-result rows: `{ tool_use_id, content, is_error }`

**filelog parsing**: JSON parser on the line + time_parser on `timestamp`. Route by `type`. Configure `start_at: end` + offset DB to handle concurrent session files under `~/.claude/projects/*/*.jsonl`. Watch out for version drift — maintain compat matrices per CLI minor.

**Disabling writes**: `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1` or `--no-session-persistence` / `persistSession: false`. If set, filelog path is empty; rely on native OTel.

## Log and trace emission

- **Native OTel path** (preferred): metrics (8 instruments) + log-signal events (9 types) + optionally traces. Push over OTLP; stable schema; user-controllable cardinality.
- **Transcripts path** (fallback/complement): full conversational detail incl. tool IO and thinking blocks. Strictly richer but undocumented.

## Configuring the integration

Two halves:

### 1. Collector side

- **OTLP receiver** on `0.0.0.0:4317` (gRPC) and `0.0.0.0:4318` (HTTP) — already always on in a `noemata collect` config.
- **filelog receiver** pointed at `${HOME}/.claude/projects/*/*.jsonl` with `operators: [{type: json_parser}, {type: time_parser, parse_from: attributes.timestamp, layout_type: gotime, layout: "2006-01-02T15:04:05.000Z"}]`.
- Inject resource attrs `service.name=claude-code`, `claude_code.source=transcript`, `host.name`, `user.name`.

### 2. Claude Code side

Three install modes:

1. **Print export block** — shell snippet the user pastes into rc file. Lowest blast radius.
2. **Write to `~/.claude/settings.json`** under `env` — recommended default. Claude Code applies per session with no shell env required. Preserve unknown keys; pretty-print; Claude Code already keeps 5 backups in `~/.claude/backups/`.
3. **Managed settings** for fleets — `/Library/Application Support/ClaudeCode/managed-settings.json` (macOS) or `/etc/claude-code/managed-settings.json` (Linux). Needs root.

Minimum settings.json.env write:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4318",
    "OTEL_SERVICE_NAME": "claude-code",
    "OTEL_METRIC_EXPORT_INTERVAL": "10000"
  }
}
```

Prefer HTTP/4318 over gRPC/4317 — works through strict egress, no gRPC keepalive weirdness, every `otelcol-contrib` build speaks it.

Higher-fidelity capture (with privacy trade-off): add `OTEL_LOG_USER_PROMPTS=1`, `OTEL_LOG_TOOL_DETAILS=1`, traces via `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1` + `OTEL_TRACES_EXPORTER=otlp`. Never enable `OTEL_LOG_RAW_API_BODIES=1` by default.

## Docker-compose test setup

See [`docker-compose.yml`](./docker-compose.yml). Claude Code needs OAuth or API key to emit anything useful. Split the matrix:

- **Filelog parsing tests** — no live Claude Code needed. Commit JSONL fixtures under `./fixtures/projects/-app-example/<uuid>.jsonl` covering every `type`, DAG branching, tool_use/tool_result correlation, thinking blocks, sidechain, version drift (one fixture per known CLI minor).
- **Native export tests** — `claude-code` service gated behind `profiles: ["live"]`. Engineer runs `docker compose run --rm claude-code claude -p "hello"` with host `~/.claude` mounted (contains credentials).

## Installation

Claude Code is not installed by the CLI — the user manages it themselves. The integration offers to write the `settings.json` `env` block to enable native telemetry.

## Open questions / gotchas

- **Schema churn**: JSONL envelope fields (`isSidechain`, `userType`, `toolUseResult`) and event names shift across CLI minors. Record `version` on every row; version the parser internally.
- **Env precedence**: shell env is respected, but managed-settings `env` outranks it. A settings.json write is silently overridden on managed fleets. Detect + warn.
- **`OTEL_RESOURCE_ATTRIBUTES` formatting**: no spaces, no quotes; percent-encode special chars.
- **Concurrent sessions**: one JSONL per session — no write contention per file, but many files rotate/start simultaneously. `filelog` with `include` + offset DB handles this.
- **Transcript retention**: `cleanupPeriodDays=30` default; older sessions silently vanish. Ship a sidecar archiver for long-range analytics.
- **Auth in CI**: `.credentials.json` is OAuth-protected. Unattended CI needs a pre-provisioned `ANTHROPIC_API_KEY` on a dedicated test account.
- **Traces are beta**: API surface may change. Gate traces UI on `version >= 2.1.x`.
- **Privacy**: `user.email` present when OAuth-authenticated. Flag in privacy docs; expose a scrubbing processor option.
- **`user.id` vs `user.account_uuid`**: `user.id` is per-install anon; `user.account_uuid` is the Anthropic account. Dedupe on `account_uuid` for user metrics; fall back to `user.id` for unauthenticated.
- **`~/.claude/telemetry/`**: internal disk buffer. Don't read.

## Primary sources

- [Monitoring usage — Claude Code Docs](https://docs.claude.com/en/docs/claude-code/monitoring-usage)
- [Claude Code settings](https://code.claude.com/docs/en/settings)
- [Docker agent sandbox — Claude Code](https://docs.docker.com/ai/sandboxes/agents/claude-code/)
- Community reverse-engineering: [simonw/claude-code-transcripts](https://github.com/simonw/claude-code-transcripts), [daaain/claude-code-log](https://github.com/daaain/claude-code-log), [databunny session file format](https://databunny.medium.com/inside-claude-code-the-session-file-format-and-how-to-inspect-it-b9998e66d56b)
