---
title: 'Agent-native Observability'
description: 'Get started with Observability using Noemata.'
---

Noemata is a semantic layer on top of your Observability data, which seamlessly connects signals with SLIs, alerts and change events. It feels more like **purpose-built Observability apps for your Observability data**, rather than generic dashboards.

Here's what Noemata can do for you and your team:

- **Excellent OpenTelemetry support**: Visualize logs, metrics and traces in meaningful ways.
- **Entities**: Leverage OpenTelemetry's entity model, or define your own.
- **Workflows**: Detect & alert on changes in your data, and get recommendations to improve performance, lower cost, or update your integrations.
- **Integrations**: Install integrations for OpenTelemetry, ClickHouse, Claude Code, Codex and more, with out-of-the-box pages and workflows. The Kubernetes pages ship in the OpenTelemetry integration.
- **Cost analysis**: Understand which of your components are driving cost — expensive queries, overprovisioned nodes or overexcited Claude Code users.
- **Accelerators**: Speed up workflows and pages by installing rollups and stored columns that queries read through the view's names.

Noemata works cleanly with coding agents:

- **Local harnesses**: Drive Noemata from Claude Code, Codex, Cursor, or Pi.
- **Workspaces**: Noemata is configured by files on disk. You or your agent can edit files on disk, review them, and publish changes to make them available to your team.
- **Flexible expression language**: One expression language powers workflows, pages, and connectors, so you can build high-fidelity interfaces and detections tailored to your data.
- **Verification loops**: Offline and online checks (`noemata validate`, `noemata test`, `noemata run`, `noemata screenshot`) verify that changes render and perform well before they are deployed.
- **Interactive notebooks**: Combine prose with live blocks and SQL queries to write incident reports, runbooks, and investigations.

## Documentation

- [Getting started](getting-started/index.md) — connect to ClickHouse or start a managed stack, and open your first page
- [Frames](frames/index.md) — model entities, views, and measures over your tables
- [Pages](pages/index.md) — build interactive UIs and notebooks with blocks and expressions
- [Alerts & workflows](workflows/index.md) — run scheduled detections, SLO burn rates, reports, and connectors
- [Integrations](integrations/index.md) — install semantic layers, pages, and collectors, or build your own package
- [Accelerators](accelerators/index.md) — analyze query cost and speed up queries with rollups, projections, and stored columns
- [Using agents](agents/index.md) — install editor skills and verify changes with `validate`, `test`, `run`, and `screenshot`
- [Workspace](workspace/index.md) — manage projects, storage modes (`fs.remote` and `fs.local`), overlays, and publishing
- [Connect your data](connect-data/index.md) — configure ClickHouse, authentication, and OpenTelemetry ingestion
- [Reference](reference/index.md) — CLI commands, `noemata.json` configuration, and schemas

## Trademarks

ClickHouse is a registered trademark of ClickHouse, Inc. (https://clickhouse.com/). OpenTelemetry and Kubernetes are registered trademarks of The Linux Foundation. Claude and Claude Code are trademarks of Anthropic, PBC. Codex and OpenAI are trademarks of OpenAI. Docker is a trademark of Docker, Inc. All other trademarks belong to their respective owners. Noemata is not affiliated with or endorsed by any of them.
