---
title: 'Frames'
description: 'A frame holds a view (the data model, entities, and measures); pages and workflows build on it.'
---

Frames are the structural semantic layer of Noemata. A frame models a thing you observe — a service, a host, an HTTP endpoint, a Kubernetes namespace, a database table, or a user — by holding a **view**: which tables it reads, how rows are scoped, and what the columns and metrics are called.

How to visualize a frame is defined in a **[page](../pages/index.md)** (`*.page.json`) at the same route, and scheduled detections or pipelines are defined in **[workflows](../workflows/index.md)** (`*.workflows.json`) beside it. A frame with no page beside it renders nothing on its own; it exists as a shared data model to be imported by other views or borrowed by pages and workflows.

## Why a semantic layer matters

In traditional dashboarding tools, every panel carries its own SQL query. If the definition of an error rate changes, or a cumulative counter resets, you have to update dozens of isolated queries.

A frame's view lets you define once what your data means:

- **Named tables and derivations** — map physical tables (`otel_traces`, `otel_logs`, `otel_metrics_sum`) to semantic names (`traces`, `entry_requests`, `api_requests`), and split single streams into focused sub-views.
- **Scalars and formatting** — define row expressions (`DurationMs`, `IsError`) and aggregates (`RequestCount`, `ErrorRate`, `DurationP95`) with display titles and units (`duration`, `percent`, `bytes`, `currency`) so every chart, stat, and table formats them consistently.
- **Measures** — declare metric semantics (`counter`, `rate`, `level`, `sli`, `distribution`) over time series so the compiler generates SQL that handles cumulative resets, series identity, and arbitrary time grains accurately.
- **Entity routing and scope** — parameterize a route such as `services/{ServiceName}` so every query on `/services/checkout` or `/services/payment` filters to that entity, along with the active time range and filter bar.

When you open a page or run a workflow, Noemata compiles its queries against the frame's view into SQL, binds the route parameters and time window, and reads the [accelerators](../accelerators/index.md) (stored columns and rollups) that serve the names a query reads.

## A minimal frame

A frame builds its view on an installed base view (or a physical table) and lists the tables it exposes. For example, `services/index.frame.json` imports `traces` and `entry_requests` from the OpenTelemetry pack:

```json
{
  "view": {
    "imports": {
      "@opentelemetry/views/combined": { "tables": ["traces", "entry_requests"] }
    },
    "tables": {}
  }
}
```

To model individual services, `services/{ServiceName}/index.frame.json` declares `ServiceName` in `scope.params`:

```json
{
  "scope": { "params": ["ServiceName"] },
  "view": {
    "imports": {
      "@opentelemetry/views/combined": { "tables": ["traces", "entry_requests"] }
    },
    "tables": {}
  }
}
```

Any [page](../pages/index.md) or [workflow](../workflows/index.md) placed at `services/{ServiceName}/` now queries `traces` and `entry_requests` with `ServiceName` already bound and filtered.

## Building on installed packs

Integrations install ready-made base views and entity frames under `@frames/`:

- **`@opentelemetry/views/*`** — `traces`, `logs`, `metrics_gauge`, `metrics_sum`, `metrics_histogram`, `storage`, `combined`, `alerts`, `changes`, `extractions`, `recommendations`, plus domain views (`hosts`, `runtime_*`).
- **`@clickhouse/views/*`** — `queries`, `metrics`, `parts`, `catalog`, and `errors` over ClickHouse's `system.*` tables.
- **`@noemata/views/*`** — Noemata's self-monitoring views (`spans`, `logs`, `detections`, `db_statements`, `clickhouse_cost`, `file_store`, `scheduler`, `storage`, `workers`, `metrics_*`).

Import from these base views when creating new frames, or customize an installed frame using `.overrides.json` overlays without forking the pack (see [Ownership, overlays & version control](../workspace/ownership-and-git.md#customizing-without-forking)).

## In this section

- **[Views](views.md)** — tables, imports, derived and parameterized tables, query levels in `from`, scalars, formatting, and entity scoping.
- **[Measures](measures.md)** — declaring `counter`, `level`, `rate`, `sli`, and `distribution` readings over `timeseries` and event tables, and verifying source guarantees.

For the visual half of a route, see **[Pages](../pages/index.md)**. For the complete JSON schema of `*.frame.json` files, inherited `+` routes, and `settings.default_timerange`, see the **[Frame, view & page schema reference](../reference/frame-schema.md)**.
