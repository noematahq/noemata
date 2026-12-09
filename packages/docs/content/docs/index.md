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

## How Noemata compares

This comparison was written in December 2026 from each product's public documentation. The other products may have changed since.

### ClickStack (ClickHouse + HyperDX + OpenTelemetry)

ClickStack pairs ClickHouse and an OpenTelemetry collector with HyperDX to provide turnkey log search, trace correlation, and browser session replay over the standard ClickHouse OTel tables (`otel_logs`, `otel_traces`, `otel_metrics_*`).

Noemata reads those same ClickHouse OTel tables — you can point Noemata at an existing ClickStack ClickHouse instance without re-ingesting data — and adds a programmable layer on top:

- **Semantic layer (`*.frame.json`)**: Define entities (services, hosts, endpoints, tenants), derived tables, and metric measures (`counter`, `rate`, `level`, `sli`, `distribution`) once, and query them by name everywhere.
- **Composable pages (`*.page.json`)**: Build interactive entity views, topology graphs, heatmaps, and tabbed hubs from composable blocks and reactive expressions.
- **Query accelerators (`*.resources.json`)**: Declare stored columns, projections, and multi-grain rollups. Publishing installs them in ClickHouse, and queries that name the view's scalars and measures read them, uniting whole rollup buckets with raw edge rows.
- **Detections and SLO workflows (`*.workflows.json`)**: Run scheduled burn-rate, change, threshold, and appearance detections with carried state, recommendations, and Slack/GitHub connectors.

ClickStack includes browser session replay and requires no file authoring when a search-centered UI fits your workflow. Noemata fits teams that want entity-centric views, custom semantic definitions, automated query acceleration, and versioned files.

### Grafana

Grafana connects to over a hundred data sources and offers a drag-and-drop dashboard builder with enterprise access controls.

Noemata takes a different architectural approach over ClickHouse:

- **Shared views vs. per-panel SQL**: Grafana queries are usually written per panel. Changing how an error rate or cumulative counter is calculated can mean editing each panel that uses it. In Noemata, a [frame](frames/index.md) defines tables, scoping, and measures once, and [pages](pages/index.md) and [workflows](workflows/index.md) reference those names directly.
- **Rollups read by name**: In Grafana, moving a slow ClickHouse panel onto a materialized view usually means changing the panel's SQL to read the target table. In Noemata, enabling a rollup in `*.resources.json` accelerates every page and workflow query that names the measures and dimensions it stores, without touching their definitions.
- **Diffable files vs. dashboard JSON**: Grafana's dashboard JSON holds layout coordinates, data source UIDs, and each panel's queries in one file. Noemata separates the data model (`*.frame.json`), presentation (`*.page.json`), detections (`*.workflows.json`), and physical accelerators (`*.resources.json`) into concise files validated by `noemata validate` and `noemata test`.

Choose Grafana when you need one UI across many non-SQL backends or prefer WYSIWYG drag-and-drop editing. Choose Noemata when your telemetry lives in ClickHouse and you want a shared semantic layer, entity routing, stateful detections, and rollups declared beside the frames they aggregate.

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

ClickHouse is a registered trademark of ClickHouse, Inc. (https://clickhouse.com/). OpenTelemetry and Kubernetes are registered trademarks of The Linux Foundation. Claude and Claude Code are trademarks of Anthropic, PBC. Codex and OpenAI are trademarks of OpenAI. Grafana is a trademark of Grafana Labs. Docker is a trademark of Docker, Inc. All other trademarks belong to their respective owners. Noemata is not affiliated with or endorsed by any of them.
