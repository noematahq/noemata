---
title: 'Accelerators'
description: 'Understand query cost and speed up pages and workflows with stored columns, projections, and rollups.'
---

Analytical queries over high-volume telemetry — extracting map attributes across millions of spans, filtering logs by pod or session, or aggregating 30-day error rates — can scan gigabytes of raw ClickHouse data if left unindexed.

Noemata lets you declare **database resources** (`*.resources.json`) alongside your frames:

- **Stored columns & skip indexes (`column`)** — materialize expensive row expressions or `Map` lookups (such as `ResourceAttributes['k8s.pod.name']`) into physical `MATERIALIZED` columns, optionally backed by `bloom_filter`, `text`, `minmax`, or `set` skip indexes.
- **Projections (`projection`)** — maintain an alternate sort order (for example, sorted by `ServiceName, Timestamp` or `ResourceAttributes['k8s.pod.name'], Timestamp`) inside a table's parts so selective point lookups skip full scans.
- **Rollups (`rollup`)** — pre-aggregate dimensions and measures (`counter`, `rate`, `level`, `sli`, `distribution`, and standard SQL aggregates) into `AggregatingMergeTree` tables at one or more time grains (`1m`, `10m`, `1h`) with automatic backfill and retention TTLs.

Pages and workflows query a frame's [view](../frames/views.md), so a query reads an accelerator through the names the view defines. When you publish a resource, view tables read the stored columns of the expressions their scalars and filters contain, and a query that names a view's scalars and measures reads a rollup that stores them, combining whole rollup buckets with raw rows at the window edges when needed. A query that writes an aggregate itself reads a rollup that stores the aggregate's states, and a query that writes a stored Map subscript itself reads the stored column when it reads raw rows. ClickHouse chooses projections on its own.

## Analyzing query cost

Noemata records the cost of every query it runs: scanned rows and bytes, execution time, and memory.

- **Route management (`+/manage`)** — every route hosts `+/manage/pages` and `+/manage/queries`, which show historical query costs, and `+/manage/resources`, which lists the resources declared by the route's subtree with their publication status, installed size, and the executions they answer or would answer. These pages and `+/manage/workflows` attribute what each stored column and rollup answers to the pages and workflows that ran the answered plans.
- **The debug panel (`⌘B`)** — select a query to open its drawer. The Resources section lists the rollups and stored columns the statement read and the rollups it skipped, with the refusal code of each. The Declarations section runs `resource analyze` for the query's plan and lists the declarations that answer it, the disabled ones that would answer it if enabled, and the rollups that do not answer it with the reason. Each declaration links to its page under `+/manage/resources`, where it can be enabled.
- **Platform self-monitoring (`@noemata/queries` and `@noemata/resources`)** — inspect the most expensive queries across your deployment and monitor the storage footprint and insert cost of every installed rollup and stored column.

## Enabling resources from the CLI

Use the `noemata resource` commands to inspect and toggle accelerators:

```sh
# List declared resources and whether each is enabled
noemata resource list

# Enable or disable a resource declaration (writes to .overrides.json on managed packs)
noemata resource enable @frames/@opentelemetry/views/traces/acceleration.resources.json#entry_latency
noemata resource disable @frames/@opentelemetry/views/traces/acceleration.resources.json#entry_latency

# Preview the physical DDL and backfill steps that publishing will run
noemata resource plan

# Inspect the deployment's installed resource ledger
noemata resource status
```

Enabling or adding a resource edits files in your checkout; run `noemata publish` to install the objects in ClickHouse and backfill rollups before the new revision is served.

## In this section

- **[Database resources](database-resources.md)** — the complete specification for `*.resources.json` files: `column`, `projection`, and `rollup` declarations, resource templates, the publication and backfill lifecycle and failure handling, and the rules by which queries read stored columns and rollups.
