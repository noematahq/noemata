---
title: 'Using agents'
description: 'Install editor skills into your coding agents and use offline and online verification loops to build frames, pages, workflows, and notebooks.'
---

Because every artifact in Noemata — frames, pages, workflows, database resources, and notebooks — is a human-readable file on disk, coding agents such as Claude Code, Codex, and Cursor can inspect your schema, query live data, author or modify files, and verify their changes through the CLI.

## Editor skills

For an agent to work effectively in a workspace, it needs to know Noemata's authoring model — what a frame is, how views and blocks fit together, which packs are installed, and how to write fast ClickHouse queries. The **`noemata`** integration teaches it by installing **skills** into the coding agents on your machine.

### What Noemata installs

- **`noemata-overview`** — high-level orientation: the shape of a route (`*.frame.json` and `*.page.json`), registered `@block/*` and `@expr/*` types, workflow and resource conventions, guaranteed installed packs (`@noemata`, `@opentelemetry`, `@clickhouse`), and the full hierarchy of these docs at `@frames/@noemata/docs/`.
- **`noemata-clickhouse`** — ClickHouse query correctness, performance rules, benchmarking, and measure semantics (`counter`, `rate`, `level`, `sli`, `distribution`).

Because `@noemata/docs` is also installed into the workspace at `@frames/@noemata/docs/`, agents read the exact same documentation files from disk that you browse here.

### Where skills install

Skills anchor at the **repository root** — where Claude Code and Cursor resolve them from — so one set serves every Noemata project in the repository. Outside a git tree they land in the project directory instead. When that root is above the project, setup names the directories and asks before writing them; declining records `skills: false`.

Under that root they are written per **host**. Noemata always writes the universal location, and writes a host's own directory when it detects that host on your machine:

- **`.agents/skills/`** — the universal location. Written every time, regardless of what is detected. Codex and other Agent Skills-compatible hosts read this path.
- **`.claude/skills/`** — Claude Code. Written when the `claude` binary is on `PATH`.
- **`.cursor/skills/`** — Cursor. Written when `cursor` or `cursor-agent` is on `PATH`.

Detection is by binary presence and is independent of telemetry integration selection. A detected skill host receives skills even when it has no telemetry integration enabled.

### Controlling skill installs

Skill writes are gated by `integrations.skills` in `noemata.json`:

```json
{ "integrations": { "skills": true } }
```

- `true` (the default) — install to every detected host.
- `false` — install to none.
- a host selector (`"claude"`, `"agents"`, or `"cursor"`), or an array of them — install to those hosts, whether or not their binary is detected.

The [`--skills` / `--no-skills`](../reference/cli-commands.md#configuration-flags) flag on [`noemata integration reinstall`](../reference/cli-commands.md#integration), `init`, and `config` takes precedence over the config for a single run. `--no-skills` installs the frame packs and file edits but writes no skills.

`integrations.external_edits` covers writes that leave the repository, such as `~/.claude/settings.json`; skills stay inside the repository, so declining `external_edits` still installs them. When you disable the `noemata` integration, the integration install removes the `noemata-`-prefixed skill directories from every known host.

## The verification loop

Agents and humans use the same CLI commands to verify changes before publishing:

1. **Static schema and reference validation (`noemata validate --changed`)** — checks JSON schemas, view scalar references, measure definitions, and template parameters without connecting to ClickHouse. With the [Claude Code integration](../integrations/claude_code.md) installed, the `validate_frames_on_edit` hook runs this check after every file edit.
2. **Online render and preview (`noemata test --changed`)** — resolves views against the live ClickHouse schema, renders affected pages (including opening drawers), and previews affected workflows with a capturing emit sink.
3. **Single-frame profiling (`noemata run <frame-id>`)** — renders one frame or runs ad-hoc semantic SQL (`--sql`) against the live backend with ClickHouse caches disabled, reporting per-block duration, scanned rows and bytes, and peak memory.
4. **Visual inspection (`noemata screenshot <frame-id>`)** — renders a route in headless Chrome and saves a PNG so you or your agent can inspect layout and chart output directly.

Once verified, review the file diff in Git and run `noemata publish` to serve the new revision to your team (see [Publishing & fetching](../workspace/publishing-and-fetching.md)).

## In this section

- **[Verification & debugging](verification-and-debugging.md)** — using the in-app debug panel (`⌘B`), `noemata validate`, `noemata test`, `noemata run`, and `noemata screenshot`.
