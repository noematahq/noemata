---
title: 'Codex'
description: 'What Codex sends Noemata, how collection changes Codex configuration, and which data the dashboards use.'
---

The Codex integration combines native OpenTelemetry with the local rollout transcripts that Codex writes for each thread. Native metrics and events describe aggregate operation across Codex surfaces. Transcripts provide the thread, conversation, configuration, work-item, token, and child-agent detail.

**Privacy.** Installing the integration edits the global `CODEX_HOME/config.toml` (`~/.codex/config.toml` by default), so the change applies to every Codex session that your user account starts on this machine. The managed configuration sets `log_user_prompt = true`, which sends prompt text in native log events. The collector also tails every rollout transcript under `CODEX_HOME/sessions/`; transcripts contain prompts, responses, and tool inputs and results. The Codex integration has no setting that turns this content off; see [Content and identity](#content-and-identity).

## What it collects

- **Native metrics** — threads, turns, tokens, responsiveness, tools, MCP, automated reviews, skills, app connectors, startup phases, compactions, and transport or local-state failures.
- **Native log events** — prompts, model transport, tool decisions and results, startup activity, and errors.
- **Transcripts** — user and assistant messages, reasoning summaries, tool exchanges, turn context, token snapshots, command and file activity, MCP work items, extensions, compactions, and parent-child thread metadata.
- **Session index** — optional thread titles.

The Usage section and `thread_cost_outlier` estimate each completed response's cost from its token counts and the pack's dated price table. Estimates use API list prices for the response's model, requested service tier, and date. ChatGPT sign-ins use plan limits and credits rather than per-token billing; their estimates show API-equivalent costs. The managed integration does not enable a trace exporter.

## What Noemata changes

Enabling the integration replaces the `[otel]` table and its subtables in `CODEX_HOME/config.toml`, preserving unrelated Codex configuration. `CODEX_HOME` defaults to `~/.codex`. The managed section points native logs and metrics at Noemata's collector and sets `log_user_prompt = true`.

The collector tails new JSONL records from `CODEX_HOME/sessions/**/rollout-*.jsonl` and `CODEX_HOME/session_index.jsonl`. It starts at the end of existing files, accepts complete records up to 4 MiB, and waits for a newline before parsing.

Enabling Codex also enables [`hostmetrics`](index.md#choosing-what-a-metrics-integration-collects). The collector then scrapes this machine's CPU, memory, disk, network, and per-process metrics. Set `integrations.installed.hostmetrics.receiver.enabled` to `false` to disable host collection.

External edits must be enabled because `config.toml` normally sits outside the project. Setup records this choice under `integrations.external_edits`.

## What you still have to do

- Restart Codex after enabling the integration. Existing processes keep their previous OpenTelemetry configuration.
- Start a new thread or append to an existing thread after the collector starts. Existing transcript contents are not backfilled.
- Keep individual tool outputs below the 4 MiB JSONL-record limit when complete transcript coverage matters.

## Content and identity

Codex rollout transcripts can contain prompts, responses, reasoning summaries, instructions, source code, file changes, commands, tool arguments, and tool results. Native prompt events also contain prompt bodies because the managed configuration enables them. The Codex integration has no content-redaction setting. Use a trusted collector and storage destination.

The conversation view and thread message counts include visible user and assistant messages. They exclude developer messages and separate user-role transcript records whose content kinds contain only injected plugin recommendations, `AGENTS.md` instructions, or environment context. The excluded records remain queryable through the `response_items` semantic table.

Turn configuration derives network access from the complete sandbox policy. An explicit `network_access` value wins. When that field is absent, `read-only` and `workspace-write` mean disabled, `danger-full-access` means enabled, and an unknown policy type remains `unknown`.

Codex transcripts contain no account identity. When Noemata writes the collector configuration, it reads available non-secret claims from `CODEX_HOME/auth.json` and adds `user.id`, `user.account_id`, `user.email`, and default `organization.id` to transcript records. It discards tokens and API keys. The extracted identity remains in the generated, gitignored collector configuration and updates the next time `noemata compose up` writes the collector configuration after an account change.

## Dashboards

The `@codex` frame pack provides:

- overview, usage, work, extensibility, and reliability sections;
- thread inventory with parent-child structure;
- per-thread conversation, activity, usage, configuration, and reliability views;
- tool inventory and tool detail;
- MCP-server inventory and server detail;
- skill inventory and skill detail.

Native metrics currently lack a reliable thread identifier. Aggregate views group them by model, surface, tool, MCP server, skill, reviewer, and related dimensions. Per-thread views use the transcript stream.

## Settings

Codex has no integration-specific Noemata settings beyond enabling it. The shared `integrations.external_edits` setting controls whether the integration install may update `CODEX_HOME/config.toml`.

## Further reading

- [Codex configuration reference](https://developers.openai.com/codex/config-reference)
