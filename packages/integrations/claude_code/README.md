# Claude Code

Collects telemetry from [Claude Code](https://docs.claude.com/en/docs/claude-code),
Anthropic's CLI coding agent. Two complementary surfaces:

- **Native OTLP export** — Claude Code emits metrics, log-events, and (on
  ≥ 2.1.x, via the enhanced-telemetry beta) traces directly via OTLP when
  the right env vars are set. Preferred path.
- **Session transcripts** — Claude Code writes append-only JSONL per session to
  `~/.claude/projects/<sanitized-cwd>/<session-uuid>.jsonl`. Scraped with the
  `file_log` receiver. Richer conversational detail than native, but schema is
  undocumented.

## What it collects

### Metrics (OTLP)

| Name                                  | Unit   | Notable attributes                                             |
| ------------------------------------- | ------ | -------------------------------------------------------------- |
| `claude_code.session.count`           | count  | —                                                              |
| `claude_code.lines_of_code.count`     | count  | `type` ∈ `added`/`removed`                                     |
| `claude_code.pull_request.count`      | count  | —                                                              |
| `claude_code.commit.count`            | count  | —                                                              |
| `claude_code.cost.usage`              | USD    | `model`                                                        |
| `claude_code.token.usage`             | tokens | `type` ∈ `input`/`output`/`cacheRead`/`cacheCreation`, `model` |
| `claude_code.code_edit_tool.decision` | count  | `tool_name`, `decision`, `source`, `language`                  |
| `claude_code.active_time.total`       | s      | `type` ∈ `user`/`cli`                                          |

### Log events (OTLP)

`claude_code.user_prompt`, `claude_code.tool_result`, `claude_code.api_request`,
`claude_code.api_error`, `claude_code.tool_decision`,
`claude_code.plugin_installed`, `claude_code.skill_activated`, plus request/
response body events when `OTEL_LOG_RAW_API_BODIES=1` (off by default).

### Traces (OTLP, Claude Code ≥ 2.1.x)

| Span name                 | Captures                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claude_code.interaction` | One span per user prompt → final response cycle. Attributes: `interaction.duration_ms`, `interaction.sequence`, `user_prompt`, `session.id`.     |
| `claude_code.llm_request` | One span per call to the model. Attributes: `gen_ai.request.model`, `input_tokens`, `output_tokens`, `cache_*_tokens`, `ttft_ms`, `duration_ms`. |

Scope: `com.anthropic.claude_code.tracing`. `interaction` spans are the
natural root for request-trace waterfalls; `llm_request` spans sit under
them.

### Session transcripts (file_log)

Every user/assistant/tool message for every session. Each line is a JSON
object with `type`, `timestamp`, `sessionId`, `uuid`, `parentUuid`, `cwd`,
`gitBranch`, `version`, plus `message` or `toolUseResult`. Schema drifts
between Claude Code minor versions — record `version` on every parsed row.

## Enabling

Enabling Claude Code contributes two edits:

1. Add the OTel env block to `~/.claude/settings.json` (per-session, no shell
   rc changes).
2. Ensure the collector config has OTLP + `file_log/claude_code` receivers.

The env block it writes:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4318",
    "OTEL_METRIC_EXPORT_INTERVAL": "10000"
  }
}
```

For Claude Code ≥ 2.1.x the integration also adds
`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1"` and
`OTEL_TRACES_EXPORTER: "otlp"` to enable the trace SDK. On an older version
those two are left exactly as they are rather than removed — the integration install keeps no
record of which values it wrote, so it never deletes a var it isn't setting.
`redact_content: true` is the exception: it writes `OTEL_LOG_USER_PROMPTS`,
`OTEL_LOG_TOOL_CONTENT`, `OTEL_LOG_ASSISTANT_RESPONSES` and
`OTEL_LOG_RAW_API_BODIES` to `"0"`, since leaving a gate behind would keep
emitting the content you asked it to stop emitting. It deliberately leaves
`OTEL_LOG_TOOL_DETAILS` on — that gate also carries the custom skill, subagent,
MCP server and plugin names, so redaction strips its content attributes in the
collector instead. See _Redaction_ in [INTEGRATION.md](frames/INTEGRATION.md).

This file is outside the repository, so the write happens only with
`integrations.external_edits` on — setup asks once and records a
decline. Keys the integration doesn't manage keep their exact value and
formatting, and a `settings.json` that isn't strict JSON is left untouched.

## Verifying

Open a new terminal (so the updated `settings.json.env` is picked up) and
run a short prompt:

```
claude -p "say hi"
```

Then query your database:

```sql
SELECT Timestamp, MetricName, Value
FROM otel_metrics_sum
WHERE ResourceAttributes['service.name'] = 'claude-code'
ORDER BY Timestamp DESC
LIMIT 20;
```

Transcripts:

```sql
SELECT Timestamp, Body
FROM otel_logs
WHERE ResourceAttributes['service.name'] IS NULL
  AND Attributes['log.file.path'] LIKE '%claude/projects%'
ORDER BY Timestamp DESC
LIMIT 20;
```

Traces (≥ 2.1.x):

```sql
SELECT Timestamp, SpanName, Duration / 1e9 AS duration_s
FROM otel_traces
WHERE ResourceAttributes['service.name'] = 'claude-code'
  AND SpanName = 'claude_code.interaction'
ORDER BY Timestamp DESC
LIMIT 20;
```

## Higher-fidelity capture (opt-in)

- `OTEL_LOG_USER_PROMPTS=1` — include the prompt text on `user_prompt` events.
- `OTEL_LOG_TOOL_DETAILS=1` — include Bash/MCP/Skill tool parameters.
- `OTEL_LOG_RAW_API_BODIES=1` — include full request/response bodies on
  `api_request` events.

None are enabled by default because they can contain sensitive content.

## Maintaining the redaction allowlist

`redact_content` stores only attributes named in `redact_content.ts` — one list
per stream (`KEPT_EVENT_KEYS`, `KEPT_SPAN_KEYS`, `KEPT_TRANSCRIPT_KEYS`, plus
`SHARED_IDENTITY_KEYS`), with everything else classified in
`KNOWN_CONTENT_KEYS`. No pattern, no prefix family: a key is stored because
somebody put it there.

**Classify from evidence, in this order.** A key's name is the weakest signal
there is — it is a label someone chose, and it misleads often enough to matter:
`result` reads generic and is an enum, `classifierMetaLines` reads like text and
holds git counters.

1. **The values.** Against a database with real traffic (see the
   `clickhouse-dev` skill for the port-forward), read what the key actually
   holds:

   ```bash
   curl -s 'http://localhost:8123/' --data-binary "SELECT k, count() AS n, arrayStringConcat(arraySlice(arrayDistinct(groupArray(substring(v,1,70))),1,5),' | ') AS vals FROM otel_logs ARRAY JOIN mapKeys(LogAttributes) AS k, mapValues(LogAttributes) AS v WHERE Timestamp >= now() - INTERVAL 30 DAY AND ServiceName='claude-code' AND k = '<key>' GROUP BY k FORMAT Vertical"
   ```

   A small closed set of enums, ids or numbers is evidence to keep. Prose, or
   anything that varies with the prompt, is evidence to drop.

2. **The upstream definition.** Claude Code's [monitoring
   docs](https://docs.claude.com/en/docs/claude-code/monitoring-usage) for
   native events; the [OTel GenAI
   semconv](https://opentelemetry.io/docs/specs/semconv/gen-ai/) for `gen_ai.*`,
   which marks exactly which attributes carry messages; and for anything
   undocumented, the emit site in the Claude Code bundle
   (`~/.local/share/claude/versions/<v>` — plain JS inside the binary, grep for
   `Nu("<event_name>"`). The emit site beats a value sample: it shows the
   expression that fills the attribute, including cases traffic has not hit.

3. **The name**, only where there is neither traffic nor a definition. Prefer
   dropping, and revisit on the next sweep rather than leaving the guess to
   harden.

Two shapes recur:

- **Namespaces are split, not swallowed.** Exact keys exist so a namespace can
  be judged per attribute. `gen_ai.*` is the worked example: semconv defines
  `request.model`, `response.id`, `usage.*` and `tool.name` as metadata, and
  `input.messages` / `output.messages` / `system_instructions` as content — so
  the first set is listed (including attributes Claude Code does not emit yet,
  where the definition is unambiguous) and the second is not.
- **Nested blobs stay out even when their fields are metadata.**
  `compactMetadata` holds only counters, uuids and a `trigger` enum today, and
  `classifierMetaLines` only git status and repo name — but a blob's fields
  cannot be reviewed one at a time, which is the whole mechanism. If you need
  what is inside, lift the fields to flat attributes first
  (`TRANSCRIPT_MESSAGE_LIFTS` is the pattern) and list those.

**When to revisit.** On a Claude Code upgrade, when a pack view starts reading a
new attribute, or when a dashboard column is unexpectedly empty under redaction.
`redact_content.test.ts` fails when the pack reads a key on neither list, which
catches the second case for you; the others need a sweep. Enumerate every key
per stream and diff against the lists:

```bash
curl -s 'http://localhost:8123/' --data-binary "SELECT ScopeName, arraySort(groupUniqArrayArray(mapKeys(LogAttributes))) FROM otel_logs WHERE Timestamp >= now() - INTERVAL 7 DAY AND ServiceName = 'claude-code' GROUP BY ScopeName FORMAT Vertical"
```

The span equivalent reads `mapKeys(SpanAttributes)` from `otel_traces`, and span
events need `arrayFlatten(arrayMap(x -> mapKeys(x), Events.Attributes))`.

**Verify before shipping.** Generate the config with
`redact_content: true`, then run a record carrying content in every new field
through the pinned collector and confirm none of it survives — `validate` proves
the statements parse, not that they redact:

```bash
~/.noemata/bin/otelcol-contrib validate --config=file:config/collector/collector.yml
```

Keys that are content go on `KNOWN_CONTENT_KEYS` even though nothing reads that
list at runtime: it is what makes the drift test meaningful, and it records that
the key was considered rather than missed.

## Known limitations

- **Managed settings win.** If your machine has
  `/Library/Application Support/ClaudeCode/managed-settings.json` (macOS) or
  `/etc/claude-code/managed-settings.json` (Linux) with an `env` block,
  that overrides `~/.claude/settings.json.env` — noemata's edit is silently
  ignored. Detect via `ls -la` on those paths.
- **Transcript retention.** Claude Code garbage-collects transcripts older
  than `cleanupPeriodDays` (default 30). If you want long-range history,
  archive externally.
- **`user.email` is on every stream.** Claude Code stamps it on native OTLP for
  OAuth-authenticated sessions; the integration stamps the same value on
  transcripts from `~/.claude.json`, which also puts it in the generated
  (gitignored) `config/collector/collector.yml`. `redact_content` drops
  conversation content but deliberately keeps identity — scrub downstream if the
  address is a concern.

## Further reading

- [Claude Code monitoring docs](https://docs.claude.com/en/docs/claude-code/monitoring-usage) — canonical source for metric/event names.
- [RESEARCH.md](./RESEARCH.md) — deep-dive on detection surface, transcript schema, and design rationale.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — engineer-facing notes (running tests, test harness layout).
