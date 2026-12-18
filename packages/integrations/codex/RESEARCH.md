# Codex source research

This reference records source-owned behavior needed to maintain collection. Collection was verified live with Codex 0.142.5 and 0.160.0.

## Detection and state

- Detect with `codex --version` after locating `codex` on `PATH`.
- Codex uses `CODEX_HOME`, defaulting to `~/.codex`, for configuration, authentication state, session transcripts, and the session index.
- `config.toml` contains user configuration.
- `auth.json` contains secrets and identity claims. Read claims locally and discard the tokens.
- `sessions/YYYY/MM/DD/rollout-*.jsonl` contains append-only thread transcripts.
- `session_index.jsonl` contains optional thread names.
- A forked or rolled-back thread can continue in a rollout file with extra UUID suffixes. The first UUID remains the thread ID.

## Native OpenTelemetry

Codex configures OpenTelemetry through the `[otel]` table in `config.toml`. The managed Noemata section uses per-signal OTLP/HTTP paths or the shared OTLP/gRPC endpoint. A configured endpoint takes precedence over the standard OTel SDK environment variables.

Noemata configures:

```toml
[otel]
log_user_prompt = true

[otel.exporter.otlp-http]
endpoint = "http://127.0.0.1:4318/v1/logs"
protocol = "binary"

[otel.metrics_exporter.otlp-http]
endpoint = "http://127.0.0.1:4318/v1/metrics"
protocol = "binary"
```

The gRPC variant uses `[otel.exporter.otlp-grpc]` and `[otel.metrics_exporter.otlp-grpc]` with the bare endpoint. Noemata does not set `trace_exporter`.

Current native logs include conversation starts, prompts, API and WebSocket activity, server-sent events, tool decisions, tool results, turn responsiveness, startup activity, and errors. Current metrics cover:

- threads and turns;
- total and typed token usage;
- turn duration, time to first token, and time to first message;
- built-in and unified-exec tool calls and latency;
- MCP calls, errors, protocol discovery, and latency;
- Responses API inference and client-overhead latency;
- automated reviewer decisions, duration, token usage, risk, approval source, and user authorization;
- skill injection, shadow selection, catalog size, selected entries, and selection latency;
- app connector and tool catalog size;
- startup phases, shell snapshots, compactions, WebSocket requests, SQLite initialization and fallback, features, and memory events.

Live Codex 0.142.5 sums and histograms use delta aggregation temporality. Metric rows generally lack a session identifier. Noemata therefore keeps aggregate metric analysis separate from transcript thread analysis.

## Rollout JSONL

Each line has a source timestamp, a top-level record type, and a payload. Verified record types are `event_msg`, `response_item`, `session_meta`, `turn_context`, `world_state`, `compacted`, and `token_usage_record`.

Verified `event_msg` payloads include task start and completion, aborts, token counts, item completion, agent messages, user messages, plans, reasoning updates, and context-compaction updates. Verified completed item types include `CommandExecution`, `Reasoning`, `McpToolCall`, `AgentMessage`, `FileChange`, `Extension`, `UserMessage`, and `ContextCompaction`.

`session_meta` can carry the parent thread, thread source, working directory, Git state, Codex version, model provider, context window, and dynamic tools. `turn_context` can carry the model, reasoning effort, approval policy, approvals reviewer, sandbox policy, collaboration mode, personality, and working directory. `token_count` carries last-turn usage, cumulative thread usage, context-window size, rate limits, and credits.

The rollout format has no stable public telemetry contract. Keep unknown records in the base transcript table, then add a derived table after verifying a useful variant against live data.

## Privacy and retention

- Transcript records can include the full conversation, instructions, reasoning summaries, source code, commands, tool arguments, and tool results.
- `log_user_prompt = true` also sends user prompts on the native log channel. `codex.tool_result` events carry full tool arguments regardless of this setting.
- The integration has no Codex-side or collector-side redaction setting.
- Filelog starts at the end. It collects appended records and does not ingest existing history on first startup.
- A single JSONL record larger than 4 MiB is not collected.
- Retention after ingestion follows the configured ClickHouse policy. Source-file retention follows Codex behavior.

## Primary sources

- [Codex repository](https://github.com/openai/codex)
- [Codex configuration reference](https://developers.openai.com/codex/config-reference)
- [OpenTelemetry metrics catalog](https://github.com/openai/codex/blob/main/codex-rs/otel/src/metrics/names.rs)
- [Session telemetry events](https://github.com/openai/codex/blob/main/codex-rs/otel/src/events/session_telemetry.rs)
- [Rollout persistence policy](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/policy.rs)
