---
title: 'Noemata'
description: 'The always-installed pack carrying these docs and a self-monitoring dashboard over Noemata itself.'
---

`@noemata` installs in every project. It has no host software to detect.

## What it installs

- **Skill** — `noemata-overview`, installed for each detected agent host (`.agents/skills/`, `.claude/skills/` and others). It explains how to author frames. See [Editor skills](../agents/index.md).
- **Documentation** — installed at `@frames/@noemata/docs/` and available in the app and to agents.
- **Self-monitoring dashboards** — use OpenTelemetry data from the app server, workflow runner, browser client, and Node runtime. The pack has eight pages: `@noemata` for the overview, plus `@noemata/ux`, `@noemata/server`, `@noemata/scheduler`, `@noemata/queries`, `@noemata/instances`, `@noemata/storage`, and `@noemata/resources`. The Resources page shows Noemata database resources, their recorded owners, storage, insert costs, and uses. The dashboards build on [`@opentelemetry/views/*`](opentelemetry.md).
- **Component views** — attribute spans, log records and ClickHouse statements to `api`, `scheduler`, `workflow`, or `bootstrap`. The `db_statements`, `file_store`, `scheduler`, `workers` and `clickhouse_cost` views report activity and resource use for those components. `clickhouse_cost` derives its `noemata_queries` table from `queries` of `@clickhouse/views/queries` and inherits that table's scalars. The pack's data reference is installed at `@frames/@noemata/README.md`.

## Settings

None — `noemata` is always installed and has no per-project configuration.
