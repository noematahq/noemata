# Claude Code semantic layer — entities, streams, measures

Status: historical design from July 2026. The current description of the
`@claude_code` views is
[`packages/integrations/claude_code/frames/README.md`](../packages/integrations/claude_code/frames/README.md).

Design outline for restructuring the `@claude_code` views into a descriptive
semantic layer: **entities** (identity dimensions, some of which are frames),
**derived tables** (distinct streams with their own scoped attributes), and a
**measures catalog** (each metric with its source, breakdowns, and honesty
notes). The view definition itself should answer "what data is there and what
dimensions does each stream carry" — today that is buried in one ~70-scalar
namespace on the logs view plus prose in `frames/README.md`.

Every claim below was verified against the live GKE `default` DB on
2026-07-29 (7-day window, 2 users, desktop/vscode-heavy — value sets are
environment- and CLI-version-dependent; treat rosters as observed, not
exhaustive). This is the pilot for a generalizable per-integration approach
(§8); the dashboard restructure that consumes it is a separate task.

## 1. The shape of the data

Four physical sources:

| Source          | Table              | Discriminator                                        | Sees                                                |
| --------------- | ------------------ | ---------------------------------------------------- | --------------------------------------------------- |
| **Metrics**     | `otel_metrics_sum` | `ServiceName = 'claude-code'`                        | Every process with telemetry on (incl. spawn noise) |
| **Events**      | `otel_logs`        | `ScopeName = 'com.anthropic.claude_code.events'`     | Every process with telemetry on                     |
| **Transcripts** | `otel_logs`        | `ScopeName = 'com.anthropic.claude_code.transcript'` | Only machines a Noemata collector tails             |
| **Spans**       | `otel_traces`      | `ServiceName = 'claude-code'`                        | Only builds with the traces beta enabled            |

**Coverage is a ladder, not a set.** Distinct sessions over 7d live:
metrics 832 (incl. `session.count` spawn noise) → events 205 (lifecycle
events fire on token-less spawns too) → token-spending 54 ≈ spans 54 →
transcripts 61 (52 conversational). The old "transcripts ≫ metrics" rule has
**inverted** in this environment: OTLP arrives from every surface (desktop,
vscode, SDK), while the filelog only covers collector-local machines. No
single source is the session universe — §3's `sessions` rollup defines the
reconciliation.

**Join spine** (verified agreement):

- `session.id` — on all four sources (metrics/spans/events/transcripts
  attributes). The universal key.
- `prompt.id` — on ~every event (100%) and transcript `user` rows (100%);
  **not on spans**. 405 distinct ≈ one per human prompt — this is the
  interaction key on the events side.
- `request_id` — `api_request` events ↔ `llm_request` spans agree **98%**;
  also on transcript `assistant` rows (100%). The request key.
- `uuid` ↔ `assistant_response.message.uuid` — 72% globally, ≈ the
  transcript coverage gap, not a key mismatch.
- `tool_use_id` — `tool_result`/`tool_decision` events ↔ tool spans (both
  100%); transcript tool-result carriers reach it via message JSON.
- `TraceId` — one trace ≈ one interaction (interaction spans are parentless
  roots; 356 spans = 356 traces); `llm_request.context = 'standalone'` calls
  root their own traces.
- Ordering: events sort by `(event.timestamp, event.sequence)` — the view's
  `SessionOrder`. Neither part is a total order alone: 26% of adjacent event
  pairs tie on `event.timestamp`, and `event.sequence` is **per-process**,
  resetting when a resumed session starts a new one (347 resets across 283 of
  1,456 sessions in 16 days). Transcripts carry the original `timestamp`
  attribute (prefer over ingest time).

**Data-quality guards** (bake into view predicates, don't rediscover):

- A transcript `uuid` is unique **within a session, not globally**: resuming
  a session copies the transcript prefix into the new session's file with
  `uuid`s kept and `sessionId` rewritten. 97% of repeated uuids (3,501/3,611
  over 7d) are these copies — concentrated in **14 sessions** (~7 resume
  chains of long conversations, 149–1,145 copied lines each), matching the
  77 `resume` starts the metrics record; desktop/VS Code resume implicitly
  on reopen, no deliberate forking needed. The copies are legitimate rows of
  the resumed session's transcript. Key messages on `(session.id, uuid)`; a
  cross-session `uniqExact(uuid)` answers "distinct authored messages"
  (copies collapse). Copied rows keep their **original** timestamps, so a
  resumed session's `min(timestamp)` is the original conversation's start —
  "session started" needs the fresh-start marker, not the row minimum.
  Collector-level alternatives assessed in §6 resolutions.
- Ingest-side duplication is an environment concern, **not an integration
  contract**. Verified live: the 2026-06 concurrent-worktree-collector era
  is over — zero non-`main` `noemata.collector.instance` rows in 7d
  (`dev-ws` runs no worktree collector; filelog offsets persist via the
  `file_storage` extension). Residue: 110 same-file re-read uuids/7d
  (~0.3%, truncation re-reads) — TTL-bounded noise, not modeled. If a rogue
  instance ever double-writes again, its rows are prunable by
  `ResourceAttributes['noemata.collector.instance']` (lightweight `DELETE`,
  after verifying a `main` copy exists for every affected uuid).
- `EventName = ''` rows exist in two transitional shapes: the pre-#495
  empty-scope tail (old camelCase vocab, TTL-gone ~Aug 2) and a dev-build
  burst (CLI 1.24012.1, Jul 22–23) that emitted events without
  `event.name`. Streams filter `EventName = '<name>'`, so both fall out
  naturally; never key on `EventName != ''` alone for "all events".
- Historic `claude-code-desktop` ServiceName rows predate the collector
  rename; exact-match `'claude-code'` excludes them (already the rule).

## 2. Entities

An entity is an identity that appears across streams. Tiers per
`frame-guidelines.md` §2: **frame** (routed page, navigation destination),
**routed-but-unsurfaced** (the frame is the peek; deep-linkable, no nav
slot), **peek-only frame** (exists for transclusion only — never a route or
nav destination), **dimension** (breakdown arm / facet only). Cardinalities
are live 7d.

| Entity           | Identity key                                    | 7d            | Tier                                               | Facts live in                                                                                             |
| ---------------- | ----------------------------------------------- | ------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **User**         | `user.id` (uuid); `user.email` display          | 2             | frame `users/{UserEmail}`                          | every signal; + `user.account_uuid`, `user.account_id`, `organization.id`                                 |
| **Session**      | `session.id`                                    | 208/54 active | frame `sessions/{SessionId}` (+ nested under user) | all streams; titles/slug/cwd/branch from transcripts; status derivable                                    |
| **Model**        | `model`                                         | 7             | routed-unsurfaced `models/{Model}`                 | llm_requests, metrics, subagent_runs (`final_model`), transcripts                                         |
| **Tool**         | `tool_name`                                     | 21 + MCP      | routed-unsurfaced `tools/{ToolName}`               | tool_executions/decisions, tool spans, hooks (via matcher), code_edits                                    |
| **MCP server**   | `server_name` / parsed `mcp__<server>__<tool>`  | 3             | routed-unsurfaced `mcp/{McpServerName}`            | mcp_connections, tool spans, `mcp_server.name` on llm_requests+metrics                                    |
| **MCP tool**     | `mcp_tool.name` / span parse                    | ~15           | dimension (within server page)                     | tool spans, llm_requests attribution                                                                      |
| **Skill**        | `skill.name`                                    | 11            | routed-unsurfaced `skills/{SkillName}`             | skill_activations, llm_requests+metrics attribution, tool spans (`skill_name`), `Skill` tool calls        |
| **Agent**        | `agent.name` / `agent_type`                     | 3             | peek-only frame (**new** — none today)             | subagent_runs, llm_requests+metrics attribution, tool spans (`subagent_type`), `query_source = 'agent:…'` |
| **Workspace**    | `Workspace` (basename of `cwd`)                 | 58 cwds       | frame `workspaces/{Workspace}`                     | **transcripts only** — no `cwd` on metrics/events/spans; cost per workspace requires the session join     |
| **Branch**       | `gitBranch`                                     | 71            | dimension                                          | transcripts only; facet on session lists, breakdown on workspace page                                     |
| **PR**           | `prNumber` + `prRepository`                     | 50/1 repo     | list + external link (no page)                     | transcript `pr-link` (roster, URL); `pull_request.count` metric (count only)                              |
| **Hook**         | `hook_name` (= `<HookEvent>:<Matcher>`)         | 73            | dimension + reliability table                      | hook_executions, hook_registrations (`hook_type`, `hook_matcher`)                                         |
| **Plugin**       | `plugin.name`                                   | 1             | dimension / inventory panel                        | plugin_loads (version, marketplace, capability counts)                                                    |
| **Entrypoint**   | `app.entrypoint`                                | ~5 values     | dimension                                          | everywhere (`cli` / `claude-desktop` / `claude-vscode` / `sdk-ts` / `sdk-cli`)                            |
| **Surface**      | `claude.surface` (resource) / `terminal.type`   | 2–3           | dimension                                          | native signals                                                                                            |
| **Version**      | `app.version` (+ `service.version` = CLI build) | 4             | dimension                                          | everywhere; regression-compare dimension                                                                  |
| **Organization** | `organization.id`                               | 1             | dimension                                          | team/enterprise deployments                                                                               |
| **Host**         | `host.name`, `noemata.collector.instance`       | few           | dimension (ops/provenance)                         | resource attributes                                                                                       |

Explicitly **not** entities:

- **API request** (`request_id`) — a stream grain (§3 `llm_requests`), with a
  drawer, not a page.
- **Error** — no stable identity; the digest key (kind × error-string
  prefix) is the triage unit (185 failures → 32 strings).
- **Interaction/prompt** (`prompt.id`) — stream grain within a session; peek,
  not route.
- **Commit** — `commit.count` carries no hash; a measure only.

Entity pages follow the anatomy in `frame-guidelines.md` §2 (facts kv → the
entity's question → related activity linking onward) and every entity is a
breakdown dimension on the streams that reference it, whether or not it has a
page.

## 3. Derived tables (streams)

The unit of the semantic layer is a **view table = one stream**: a stated
grain, an identity key, a source predicate, and **stream-scoped scalars**
(`view.tables[].with`). The import-level namespace keeps only cross-stream
identity/context: `SessionId`, `UserId`, `UserEmail`, `OrganizationId`,
`AppVersion`, `Entrypoint`, `TerminalType`, `Surface`, `Model`, `PromptId`,
`RequestId`, `EventName`. Everything else moves into the stream that owns it
— `HookName` stops being a column of the transcript stream, and reading a
table definition answers "what is this stream and what can I group it by".
(The mechanism exists today — `tool_results` already chains off `events` with
its own `with`; this outline finishes the job.)

Aggregates live on their stream too: `ToolFailureRate` belongs to
`tool_executions`, not the global namespace.

**A stream earns its own table when its attribute schema drifts from its
siblings'** — that is why `prompts` and `responses` are separate tables
rather than facets. Start small: the tables below are the observed streams,
not every conceivable sub-partition; within a table, a predicate scalar is
enough until the schemas diverge (e.g. `messages` keeps its human vs
tool-result-carrier split as predicates).

### 3.1 Event streams (universal telemetry; cheapest; the spine)

All filter `events` (= logs where `IsEvent`) by `EventName`; all carry the
shared identity set plus `prompt.id` and `event.sequence` (both ~100%).

| Stream               | Grain / key                             | Rows 7d | Attributes (scoped scalars)                                                                                                                                                                                                                                                                | Entities                                                    |
| -------------------- | --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `llm_requests`       | one Messages API call · `request_id`    | 14.3k   | `Model`, `Effort`, `QuerySource`, `Speed`, `InputTokens`, `OutputTokens`, `CacheReadTokens`, `CacheCreationTokens`, `CostUsd` (+ `cost_usd_micros`), `DurationMs` (verbosity, not latency), `ClientRequestId`, attribution `AgentName`/`SkillName`/`McpServerName`/`McpToolName` (~25–32%) | model, session, user, interaction, agent, skill, MCP server |
| `api_errors`         | one failed call / exhausted retry       | 11      | `ErrorKind` (`api_error` \| `api_retries_exhausted`), `StatusCode`, `ErrorMessage`, `Attempt` / `TotalAttempts`, `TotalRetryDurationMs`, `Model`, `QuerySource`                                                                                                                            | model, session, user                                        |
| `tool_executions`    | one completed tool call · `tool_use_id` | 16.2k   | `ToolName` (MCP genericized to `mcp_tool` — resolve real names via spans), `Success`, `DurationMs`, `ToolInput` (100%!), `ToolParameters` (66%), `ToolInputBytes`, `ToolResultBytes`, `ErrorMessage`/`ErrorType` (2%), `McpServerScope` (6%)                                               | tool, session, user, interaction                            |
| `tool_decisions`     | one permission decision · `tool_use_id` | 16.2k   | `Decision` (`accept` \| `reject`), `DecisionSource` (`config` 99.7% \| `user_temporary` \| `hook` \| `user_reject`), `ToolName`, `ToolParameters`, `ToolSource`                                                                                                                            | tool, session, user                                         |
| `prompts`            | one human prompt · `prompt.id`          | 353     | `PromptText` (gated), `PromptLength`, `MessageUuid` (81%), `CommandName`/`CommandSource` (7% — slash commands)                                                                                                                                                                             | session, user, interaction                                  |
| `responses`          | one assistant response · `message.uuid` | 4.3k    | `ResponseText` (gated), `ResponseLength`, `Model`, `QuerySource`, `RequestId`                                                                                                                                                                                                              | model, session, interaction                                 |
| `hook_executions`    | one hook batch run                      | 31.5k   | `HookName`, `HookEvent` (`PreToolUse`/`PostToolUse`/`Stop`/…), `HookSource`, `TotalDurationMs`, `NumHooks`, `NumSuccess`, `NumBlocking`, `NumCancelled`, `NumNonBlockingError`, `ManagedOnly`, `SafeMode` (use `hook_execution_complete`; `_start` adds nothing)                           | hook, tool (via matcher), session                           |
| `hook_registrations` | one registered hook at startup          | 922     | `HookName`, `HookEvent`, `HookType`, `HookMatcher`, `HookSource`                                                                                                                                                                                                                           | hook, session                                               |
| `subagent_runs`      | one completed sub-agent                 | 116     | `AgentType`, `AgentSource`, `IsBuiltIn`, `IsAsync`, `Model`, `FinalModel`, `ModelSwapped`, `TotalTokens`, `TotalToolUses`, `DurationMs`                                                                                                                                                    | agent, model, session                                       |
| `skill_activations`  | one skill invocation                    | 276     | `SkillName`, `SkillSource`, `InvocationTrigger` (`nested-skill` 89% \| `user-slash` \| `claude-proactive`)                                                                                                                                                                                 | skill, session                                              |
| `mcp_connections`    | one server connection attempt           | 186     | `ServerName` (100% — **newer CLIs carry it**; README's "no server name" is stale), `Status`, `TransportType`, `ServerScope`, `IsPlugin`, `DurationMs`, `ErrorMessage`/`ErrorCode` (16%)                                                                                                    | MCP server, session                                         |
| `plugin_loads`       | one plugin load at startup              | 113     | `PluginName`, `PluginVersion`, `PluginScope`, `MarketplaceName`, `EnabledVia`, `HasMcp`, `HasHooks`, `HostOwnedMcp`, `AgentPathCount`, `CommandPathCount`, `SkillPathCount`, `SafeMode`                                                                                                    | plugin, session                                             |
| `compactions`        | one context compaction                  | 3       | `Trigger`, `PreTokens`, `PostTokens`, `Success`, `DurationMs`                                                                                                                                                                                                                              | session                                                     |
| `lifecycle_events`   | misc, keyed by `EventName`              | ~70     | `at_mention` (`MentionType`, `Success`), `permission_mode_changed` (`FromMode`, `ToMode`), `auth`, `internal_error`                                                                                                                                                                        | session                                                     |

`QuerySource` vocabulary is **version-dependent**: current builds emit `sdk`,
`agent:builtin:<name>`, `prompt_suggestion`, `generate_session_title`,
`web_fetch_apply`, `web_search_tool`, `compact`; the documented
`main`/`subagent`/`auxiliary` is the older vocabulary. A stable
**`RequestClass` scalar** ships on top — `main` (`main`, `sdk`), `agent`
(`subagent`, `agent:%`, or `agent.name != ''`), `auxiliary` (any other
non-empty value) — and raw `QuerySource` stays as the long-tail dimension.

### 3.2 Transcript streams (content-bearing; collector-local)

All filter `transcripts` by `TranscriptType`; conversational rows carry
`cwd`/`Workspace`, `GitBranch`, `Entrypoint`, `IsSidechain`, `slug`
(session slug, newer versions).

| Stream            | Grain / key                                                         | Rows 7d   | Attributes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Entities                                       |
| ----------------- | ------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `messages`        | one conversation row · `(session.id, uuid)` (tree via `parentUuid`) | 34k       | `MessageRole`, `MessageContent`, `Model`, `StopReason`, `Message{Input,Output,CacheRead}Tokens`, `RequestId`, `Effort` (95%), attribution `AttributionSkill`/`AttributionMcpServer`/`AttributionMcpTool` (~24–29%), and the user-row split: `ToolUseResult` + `SourceToolAssistantUuid` (94% of `user` rows are tool-result carriers) vs human messages (`PromptId`, `PromptSource`, `Origin`, `IsMeta`, `PermissionMode`); rare flags `IsApiErrorMessage`, `IsCompactSummary`, `ToolDenialKind` | session, model, workspace, branch, interaction |
| `session_titles`  | latest title per session                                            | 5.7k      | `AiTitle` \| `CustomTitle` (custom wins); re-emitted continuously — `anyIf`/`argMax` lookups only                                                                                                                                                                                                                                                                                                                                                                                                | session                                        |
| `session_prs`     | one PR link (dedup by `prNumber`)                                   | 1.7k → 50 | `PrNumber`, `PrUrl`, `PrRepository`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | PR, session, workspace                         |
| `system_notices`  | one system row                                                      | 389       | `Subtype`, `Level`, hook feedback (`HookCount`, `HookInfos`, `HookErrors`, `HookAdditionalContext`, `PreventedContinuation`, `ToolUseId`, 71%) and **API retry markers** (`RetryAttempt`, `MaxRetries`, `RetryInMs`, `ErrorMessage`, 26%)                                                                                                                                                                                                                                                        | session, hook, tool                            |
| `attachments`     | one injected context item                                           | 5.5k      | `Attachment` (JSON), `slug`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | session, skill/MCP (via content)               |
| `session_markers` | lifecycle, keyed by `TranscriptType`                                | ~4.8k     | `last-prompt` (`LastPrompt`, `LeafUuid`), `mode` (`Mode`), `queue-operation` (`Operation`, `Content`), `file-history-snapshot`, `frame-link` (`FrameUrl`, `Path`, `Title` — Noemata-written), version-dependent others                                                                                                                                                                                                                                                                           | session                                        |

### 3.3 Span streams (traces beta; hierarchy and true latency)

All carry the full identity set (including `user.email` — richer than the
current spans view exposes) and parse into five types via `SpanName` /
`span.type`.

| Stream                 | Grain / key                                                           | Rows 7d | Attributes                                                                                                                                                                                                                                                                                                                                                                      | Entities                                |
| ---------------------- | --------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `interaction_spans`    | one prompt→response cycle · `TraceId` (root span)                     | 356     | `InteractionDurationMs`, `InteractionSequence`, `PromptText`/`PromptLength` (gated). Enrichment only — interaction **identity is `prompt.id`** (events); spans carry no `prompt.id`, bridge via contained `llm_request.request_id`                                                                                                                                              | session, user                           |
| `llm_request_spans`    | one API call · `request_id` (98% joins to `llm_requests`)             | 14.6k   | `TtftMs` (the latency truth), `DurationMs`, `Attempt` (retry chains — events lack it), `Success`, `StopReason`, `Speed`, `LlmContext` (`interaction` 66% \| `tool` 32% \| `standalone` 2%), `gen_ai.system`/`gen_ai.request.model`/`gen_ai.response.id`/`gen_ai.response.finish_reasons`, token counts, `AgentId`/`ParentAgentId`                                               | model, session, interaction, agent      |
| `tool_spans`           | one tool dispatch · `tool_use_id`                                     | 16.6k   | `ToolName` (**real MCP names** `mcp__<server>__<tool>` → `McpServer`/`McpToolName`), `gen_ai.tool.call.id`, `FilePath` (33%), `FullCommand` (58%), `AgentId` (38%), `SkillName` (2%), `SubagentType` (1%)                                                                                                                                                                       | tool, MCP server, session, agent, skill |
| `tool_execution_spans` | inner execution phase · `tool_use_id`                                 | 16.6k   | `Success`, `DurationMs`, `ErrorMessage` (2%) — no `tool_name`; join parent span. 13% of failures are span-only (events under-report)                                                                                                                                                                                                                                            | tool (via parent), session              |
| `approval_waits`       | one permission wait · child of tool span                              | 16.6k   | `Decision` (`'unknown'` for auto-approved), `DecisionSource`, `DurationMs`. Fires on **every** tool call — 85% <100ms; sum = idle time, not friction. Span-side `source` is `'unknown'` on 100% of spans over full retention — the `user_*` vocabulary exists only on `tool_decision` events, so human-filtering is events-side; the honest span metric is the ≥2s-floor median | tool, session, user                     |
| **Trace hierarchy**    | `interaction → llm_request → tool → tool.execution + blocked_on_user` |         | The session waterfall; `standalone` llm_requests root their own traces                                                                                                                                                                                                                                                                                                          |                                         |

### 3.4 Metric streams (pre-aggregated; universal; cheapest per query)

One table per `MetricName`, each scoping exactly the datapoint attributes
that metric carries (all carry the full identity set: `session.id`,
`user.*`, `organization.id`, `app.version`, `app.entrypoint`,
`terminal.type`; delta temporality — `sum()` is correct). **Streams scope
dimensions; measures stay view-wide**: a measure's `sumIf(Value, MetricName
= …)` makes it valid on the union, streams inherit it, and a multi-measure
panel queries `metrics_sum` in one scan — Claude Code's metrics interleave
in the same granules, so per-metric scans read ~2× for two measures
(`EXPLAIN ESTIMATE`, 24 h: 235,664 rows split vs 121,864 union). Never join
sibling streams to combine measures.

| Stream           | MetricName                            | Rows 7d | Scoped dimensions                                                                                                                                                                     |
| ---------------- | ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token_usage`    | `claude_code.token.usage`             | 41.3k   | `TokenType` (`input`/`output`/`cacheRead`/`cacheCreation`), `Model`, `Effort`, `QuerySource`, attribution `SkillName` (29%) / `McpServerName`+`McpToolName` (26%) / `AgentName` (23%) |
| `cost_usage`     | `claude_code.cost.usage`              | 10.3k   | `Model`, `Effort`, `QuerySource`, same attribution trio — **attributed spend works from metrics alone**                                                                               |
| `session_starts` | `claude_code.session.count`           | 878     | `StartType` (`fresh`/`resume`) — process spawns, ~12× conversations; label accordingly                                                                                                |
| `line_changes`   | `claude_code.lines_of_code.count`     | 4.3k    | `ChangeType` (`added`/`removed`), `Model`                                                                                                                                             |
| `code_edits`     | `claude_code.code_edit_tool.decision` | 2.2k    | `EditDecision`, `EditLanguage`, `EditTool` (`Edit`/`Write`), `Source` (undocumented today)                                                                                            |
| `commits`        | `claude_code.commit.count`            | 228     | identity only                                                                                                                                                                         |
| `pull_requests`  | `claude_code.pull_request.count`      | 48      | identity only (roster + URLs live in `session_prs`)                                                                                                                                   |
| `active_time`    | `claude_code.active_time.total`       | 353     | `ActiveType` (`cli` = workload across concurrent processes, not wall clock; `user` too sparse to use)                                                                                 |

## 4. Measures catalog

Per measure: definition, authoritative source (→ alternates), breakdown
dimensions, honesty notes (`frame-guidelines.md` §5 distilled the rules; this
is the per-measure application).

### Spend & tokens

| Measure                | Source (authoritative → alternate)                                       | Breakdowns                                                              | Notes                                                                                   |
| ---------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Cost                   | `cost_usage` → `llm_requests.CostUsd` (per-request grain)                | model, effort, user, session, entrypoint, query source, skill/MCP/agent | List-price estimate for subscription users, not a bill. `sumOrNullIf` for gap rows      |
| Tokens (by type)       | `token_usage` → `llm_requests` token columns → `messages.Message*Tokens` | token type, model, effort, user, session, + attribution trio            | Transcript fallback covers telemetry-off sessions (usage per message)                   |
| Attributed cost/tokens | attribution trio on `cost_usage`/`token_usage`/`llm_requests`            | skill, MCP server, MCP tool, agent                                      | ~25% coverage = requests made _inside_ that context; absence = main loop ("direct")     |
| Cache-write share      | `cacheCreation / (input + cacheRead + cacheCreation)` on `token_usage`   | model, session, user                                                    | The cache metric that moves (1.2–2.9% daily). Cache _hit_ rate is pinned ~0.9999 — dead |
| $/MTok                 | `Cost / Tokens` on `cost_usage`+`token_usage`                            | model (categorical bar)                                                 | A property of a category — never a time series, never stacked                           |

### Latency & throughput

| Measure              | Source                                                                 | Breakdowns                      | Notes                                                                             |
| -------------------- | ---------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------- |
| TTFT p50/p95         | `llm_request_spans.TtftMs` (spans only)                                | model, effort, speed            | The latency truth; needs traces beta                                              |
| Output tokens/s      | `sum(output) / sum(duration)` on `llm_requests` or spans               | model                           | The honest rate metric                                                            |
| Request duration     | `llm_requests.DurationMs`                                              | —                               | **Verbosity proxy** (corr 0.85–0.99 with output tokens) — drawer field, not a KPI |
| Interaction duration | `interaction_spans.InteractionDurationMs` → event span per `prompt.id` | session, user                   | Event derivation (max−min `event.timestamp` per prompt.id) covers beta-less hosts |
| Tool duration        | `tool_executions.DurationMs` → `tool_spans`/`tool_execution_spans`     | tool, MCP server/tool           | Events for coverage; spans for per-MCP-tool detail                                |
| Hook overhead        | `hook_executions.TotalDurationMs` sums                                 | hook, hook event, tool, session | Top-3 hooks ≈ 88% of total; per-Edit +645ms class findings                        |

### Reliability

| Measure               | Source                                                                                                | Breakdowns                                      | Notes                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Tool failure rate     | `tool_executions` (`success`) + `tool_execution_spans` for span-only failures                         | tool (events), MCP server/tool (spans), session | Events call every MCP tool `mcp_tool` — per-tool failure needs spans; MCP ~6.6× builtin rate |
| MCP failure rate      | `tool_executions` where `ToolName = 'mcp_tool'`                                                       | server (join spans for which)                   | The one place the generic literal helps: join-free rate                                      |
| API errors            | `api_errors` **count** (+ status codes)                                                               | model, error kind                               | Single digits/week — counts, never rates                                                     |
| Retries               | `llm_request_spans.Attempt` → `api_errors` (exhausted) → `system_notices` retry markers               | model                                           | 0.47% — a drawer field; events' `api_request` has no `attempt`                               |
| MCP connection health | `mcp_connections` (`Status`, `ErrorMessage`)                                                          | server, transport, scope                        | Now has `ServerName` — per-server connection reliability works from events                   |
| Hook failures         | `hook_executions` (`NumBlocking`, `NumNonBlockingError`, `NumCancelled`)                              | hook, session                                   | `num_blocking` near-dead in practice; digest, don't rate                                     |
| Compaction            | `compactions` (`Success`, `PreTokens − PostTokens`)                                                   | session                                         | Rare; count + context-reclaimed                                                              |
| Error digest          | union: `api_errors` ∪ failing `tool_executions`/`tool_execution_spans` ∪ `messages.IsApiErrorMessage` | kind × error prefix                             | 185 failures → 32 strings; drawer carries latest example's `ToolInput` payload               |

### Friction & governance

| Measure             | Source                                                        | Breakdowns           | Notes                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval wait       | `approval_waits` floored ≥2s, **median**                      | user, session        | Unfiltered sum measures bedtime (29.3h overnight wait = 73% of a week's "blocked" time); span `source` cannot isolate humans — pair with `tool_decisions` for who decided |
| Human decisions     | `tool_decisions` where `DecisionSource` starts `user_`        | tool, decision, user | 0.46% of decisions; `config` is 99.7%                                                                                                                                     |
| Decision mix        | `tool_decisions` by `DecisionSource`                          | source, tool         | Governance posture (config vs interactive vs hook)                                                                                                                        |
| Open work / pending | `uniq(tool_use_id)` in `tool_spans`∖`tool_executions` results | session              | Bounded window (8h); idle REPLs undetectable                                                                                                                              |
| Permission modes    | `session_markers.mode` + `lifecycle_events` mode changes      | mode, session        | Rare; session facts, not KPIs                                                                                                                                             |
| Edit accept rate    | `code_edits`                                                  | —                    | Pinned ≡ 1.0 — drawer field, never a KPI                                                                                                                                  |

### Output & activity

| Measure             | Source                                                    | Breakdowns                            | Notes                                                                                 |
| ------------------- | --------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- |
| Lines added/removed | `line_changes`                                            | change type, model, user              |                                                                                       |
| Commits / PRs       | `commits`, `pull_requests` → `session_prs` for the roster | user, session; PR → repo              | Roster + URL from transcripts; metric is the count                                    |
| Active sessions     | `uniqExact(session.id)` on `token_usage`                  | user, entrypoint                      | The conversation count. `session_starts` = spawns (~12×) — label as such or drop      |
| Sessions (universe) | events ∪ transcripts ∪ token_usage rollup                 | has-transcript, traced, active facets | Each source is a _facet_ of the session, not a competing count (§1 ladder)            |
| Interactions        | `uniq(prompt.id)` on events → `interaction_spans`         | session, user                         | 405 vs 356: events cover more; spans add duration + hierarchy                         |
| Messages            | `messages` (`uniqExact(session.id, uuid)`)                | role, model, sidechain                | Per-session counting needs no dedup; cross-session `uniq(uuid)` collapses fork copies |
| Users               | `uniqExact(user.id)` anywhere                             | —                                     |                                                                                       |
| Agent time          | `active_time` (`cli`)                                     | —                                     | Workload total, not wall clock (concurrent worktrees double-count)                    |
| Context per request | `input + cacheRead` per `llm_requests` row over time      | session (trajectory), model           | The context-growth story; pairs with `compactions`                                    |

## 5. Cross-signal derivation rules

The user-visible principle: **a concept is not owned by a signal.** For each
concept, one authoritative source + derivation fallbacks, so surfaces degrade
honestly when a source is absent (no beta, no transcript, telemetry off):

| Concept          | Events                                | Transcripts                          | Spans                              | Metrics                 |
| ---------------- | ------------------------------------- | ------------------------------------ | ---------------------------------- | ----------------------- |
| LLM request      | **authoritative** (`llm_requests`)    | per-message usage via `request_id`   | TTFT/attempt/hierarchy enrichment  | token/cost rollup       |
| Interaction      | **authoritative** (`prompt.id` group) | reply grouping (user-msg boundaries) | duration + waterfall (`TraceId`)   | —                       |
| Tool call        | **authoritative** (`tool_executions`) | tool-result carrier rows (payload)   | real MCP names, inner phase, waits | `code_edits` subset     |
| Session identity | lifecycle + ids                       | **titles, slug, cwd/branch, PRs**    | waterfall                          | start type, spawn count |
| Cost/tokens      | per-request grain                     | per-message fallback (telemetry off) | per-request (spans)                | **authoritative**       |
| Latency          | — (`duration_ms` = verbosity)         | —                                    | **authoritative** (TTFT)           | —                       |
| Errors/retries   | `api_errors`; tool failures           | retry markers, `isApiErrorMessage`   | `attempt`, span-only tool failures | —                       |
| MCP tool naming  | generic `mcp_tool` (rate-capable)     | `attributionMcpServer/Tool`          | **authoritative** (`mcp__s__t`)    | `mcp_server.name` attr  |
| PRs              | —                                     | **authoritative** (`session_prs`)    | —                                  | count only              |
| Workspace/branch | —                                     | **only source**                      | —                                  | —                       |

Derivation idioms worth standardizing (each verified live): interactions
from events (`prompt.id` group; agrees with interaction spans where both
exist), llm_request enrichment (events⊕spans on `request_id`, 98%), tool-name
resolution (events⊕spans on `tool_use_id`), transcript-led session rollup
with metrics left-join (both sides bound), token fallback from `messages`
usage.

## 6. What changes in the views (implementation sketch)

1. **Restructure `views/logs.frame.json`**: import-level `with` shrinks to
   the shared identity set; every stream in §3.1/§3.2 becomes a `tables`
   entry chaining off `events` / `transcripts` with its scoped scalars and
   aggregates. Same for `views/spans.frame.json` (§3.3 tables) and
   `views/metrics.frame.json` (§3.4 per-metric tables).
2. **Add the missing scalars** the live data now carries: `ToolInput`,
   `ToolParameters`, `ToolSource`, `ServerName` (mcp_connections),
   `MessageUuid` on responses, `EventSequence`, `PromptId` on events,
   `CostUsdMicros`, `ClientRequestId`, attribution trio on
   events+metrics+transcripts, `SkillName`/`SubagentType`/`AgentId` on tool
   spans, `gen_ai.*`, `FinalModel`/`ModelSwapped`, `HookType`/`HookMatcher`,
   `ManagedOnly`/`SafeMode`, plugin fields, `FromMode`/`ToMode`,
   compaction fields, `Slug`, `ToolUseResult`/`SourceToolAssistantUuid`,
   `PromptSource`/`Origin`/`IsMeta`, `CommandName`/`CommandSource`,
   `UserEmail` on spans, retry-marker fields on `system_notices`.
3. **Keep predicates projection-eligible**: stream predicates are native
   `WHERE` on `ScopeName`/`EventName` equality (rides `proj_service_time`);
   identity lookups stay raw single-key map access; retention-bound any
   `IN (SELECT …)`.
4. **Rewrite `frames/README.md` around the streams**: one section per table
   (grain, key, attributes, entities, honest-use), the entity table from §2,
   and the measures catalog from §4. The README stops being the only place
   the structure exists — it documents what the view now states.
5. **Re-point pages**: panels move `from: "logs"` to their stream
   (`from: "tool_executions"` etc.). Purely mechanical for existing queries;
   validates with `noemata run` per route.
6. **Out of scope, noted**: MV/projection-backed entity rollups (the 7d
   window lever for hub/user pages) — a later perf decision; the streams are
   the input to it either way.

Resolutions (2026-07-29 review):

- **`prompts`/`responses` are separate tables**, not facets — schema drift
  across streams is the split indicator, and it is present. Start small
  otherwise (§3's rule).
- **Interaction identity is `prompt.id`**; `interaction_spans` (`TraceId`)
  is enrichment — duration and the waterfall.
- **`RequestClass` ships as a scalar** (arm mapping in §3.1); raw
  `QuerySource` stays as the long-tail dimension.
- **Agent is a peek-only frame** — transcluded where agents surface
  (breakdowns, subagent panels), never a route or nav destination.
- **No `errors` union table; failures stay per-stream.** Each stream owns
  its failure predicate and its denominator; the triage digest is an
  authored surface composing one bounded query per stream over a shared
  template. Why the union table loses: (1) it cannot be complete — 13% of
  tool failures exist only on spans, and a logs-view table cannot union
  across signals; (2) its attribute schema is the mixed bag this redesign
  removes (`status_code` vs `tool_name` vs hook counters share nothing but
  time and session — the schema-drift rule says split); (3) rates need
  per-stream denominators (tool failure rate = failing/total
  `tool_executions`), which a numerators-only union cannot carry. Cost of
  per-surface: the "all errors" feed is authored once per triage surface
  instead of being one `from` — acceptable, since triage is one surface
  while the streams have many consumers.
- **`usage_snapshots` (statusline plan limits) stays out** of the semantic
  layer — the capture is statusline-dependent per host and cannot be
  collected consistently across entrypoints.
- **Multi-ingest is not an integration concern** (verified, §1): the
  concurrent-collector era is over; what remains is resume-copy semantics —
  modeled as the `(session.id, uuid)` key — plus ~0.3% TTL-bounded re-read
  residue, ignored. **Collector-level handling was assessed and rejected.**
  Dropping copies at ingest is wrong by construction: the copied prefix _is_
  the resumed session's transcript, so dropping it makes every resumed
  session start mid-conversation. Detection is not stateless either: the
  filelog receiver exposes no file-creation-time attribute to compare a
  line's embedded timestamp against (only name/path/owner/permissions/
  record-number), and contrib's `logdedup` windows are seconds while resume
  copies arrive hours-to-days later. The one honest ingest-side option is a
  **stamp, not a drop** — OTTL `observed_time − time > threshold` marks
  likely prefix copies (false positives: collector-downtime catch-up) so
  cross-session feeds can filter without grouping. Add it only if
  `(session.id, uuid)` grouping ever shows up in a query budget.

## 7. Corrections to current docs/views (found while verifying)

- `mcp_server_connection` **does** carry `server_name` (100%) on current
  CLIs — README says it doesn't; the MCP entity no longer depends on spans
  for connection health.
- `tool_result` carries `tool_input` at 100% (README omits it) — the error
  drawer's payload no longer needs a transcript join.
- `assistant_response` is documented as "response summary event" but carries
  `response`, `response_length`, `message.uuid`, `model`, `query_source`,
  `request_id` — a full stream that bridges events↔transcripts.
- `query_source` and `decision.source` value sets drifted (see §3.1);
  `user_reject` is a live decision-source value.
- Metrics carry `user.email`/`user.account_id`/`organization.id` and the
  skill/MCP/agent attribution — the metrics view exposes none of these
  today (`UserEmail` exists only on logs).
- Interaction spans have no `prompt.id`; the README's join-key section
  should state the bridge (via `llm_request.request_id`).
- `blocked_on_user` spans carry `source = 'unknown'` universally and no
  `tool_use_id`/tool keys — approval attribution (which tool, who decided)
  is events-side (`tool_decision`) or via the parent span; only the wait
  duration itself is span-truth.
- The README's "Transcripts are multi-ingested — always deduplicate"
  section is outdated: repeated uuids are 97% session-fork prefix copies (a
  Claude Code data property — key on `(session.id, uuid)`), not ingest
  duplicates, and same-file re-reads are ~0.3% residue now that filelog
  offsets persist. Rewrite it as fork/lineage semantics.

## 8. Generalization (the later task)

The recipe this pilot establishes, applicable per integration:

1. **Enumerate sources** and their coverage ladder (which entity universes
   each source sees; the join spine with measured agreement).
2. **Declare streams as view tables** — grain, key, predicate, scoped
   attributes — instead of a flat scalar namespace. The view definition _is_
   the data catalog.
3. **Classify entities into tiers** (frame / routed-unsurfaced / peek-only
   frame / dimension) with identity keys and where their facts live.
4. **Publish a measures catalog** — authoritative source, alternates,
   breakdowns, honesty notes — so pages cite a measure instead of
   re-deriving it.
5. **Verify against live data first** (`frame-guidelines.md` §7): attribute
   coverage percentages and value sets, not schema docs.

Candidate mappings: `@opentelemetry` (entities: service, endpoint/route,
host, pod; streams: requests from spans, errors, deploys), `@clickhouse`
(queries/query shapes, tables, users; streams: query_log-derived),
`@docker` (containers), `@opentelemetry` hosts (processes, disks), `codex` (same
entity families as claude_code with its own vocabulary).
