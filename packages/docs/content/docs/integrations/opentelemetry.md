---
title: 'OpenTelemetry'
description: 'The semantic layer every OTel-based dashboard builds on, plus the dashboards built on it — one pack, always installed.'
---

`@opentelemetry` is one of the three [always-installed](index.md#the-always-installed-integrations) integrations. The pack declares and reads the tables written by the [collector](../connect-data/send-telemetry.md), and includes dashboards built on those views. It adds no collector config of its own.

## What it installs

- **Base views** — `@opentelemetry/views/traces`, `views/logs`, `views/metrics_sum` / `metrics_gauge` / `metrics_histogram`, `views/storage`, and the combined `views/combined`. These are page-less: they name the OpenTelemetry semantic conventions once — `ServiceName`, `DurationP95`, `IsError`, and the rest — as pure, reusable bindings that every other pack's frames build on via `imports`. See [Views](../frames/views.md).
- **Dashboards** — a hub with six sections: Overview, RUM, Infrastructure, Volume, Databases, and Reliability. Overview shows the alerts-and-changes rail, services with the largest error-rate changes, and the busiest services. The other sections cover browser apps, hosts and pods, ingest volume and storage, database calls, and failure triage. Separate listings show services, traces, hosts, and Kubernetes namespaces. Entity pages cover services, entry operations, RUM sessions, traces, hosts and processes, and Kubernetes namespaces, workloads, and pods. Service, host, namespace, and pod pages show alerts and recorded changes for that entity and its descendants.

## Tables

The pack declares the seven tables written by the collector's ClickHouse
exporter as [`table` entries](../accelerators/database-resources.md#table).
[`collect.schema`](../reference/project-config.md#collect) selects whether the
entries are enabled. When `collect.schema` is unset, the owner is `noemata` and
the entries are enabled. The entries define the columns, indexes, and keys for
the tables:

| Table                                                        | Entry                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `otel_logs`                                                  | `@frames/@opentelemetry/views/logs/tables.resources.json`              |
| `otel_traces`                                                | `@frames/@opentelemetry/views/traces/tables.resources.json`            |
| `otel_metrics_sum`                                           | `@frames/@opentelemetry/views/metrics_sum/tables.resources.json`       |
| `otel_metrics_gauge`                                         | `@frames/@opentelemetry/views/metrics_gauge/tables.resources.json`     |
| `otel_metrics_histogram`                                     | `@frames/@opentelemetry/views/metrics_histogram/tables.resources.json` |
| `otel_metrics_exponential_histogram`, `otel_metrics_summary` | `@frames/@opentelemetry/tables.resources.json`                         |

- With `noemata`, the entries are enabled and `managed: true`: `noemata publish` creates the tables and owns them. A table that the exporter created has no owner. `noemata init`, `noemata publish`, and `noemata upgrade` adopt it after approval: they ask in a terminal, and `--adopt-tables` approves without a prompt.
- With `collector`, the entries are disabled: the exporter creates the tables, the views read them as the database describes them, and publication sends no statement to them.
- `retention` of each entry follows `collect.schema.noemata.default_retention`: publication sets the tables' `TTL` to that duration. Without the setting the entries declare no retention.
- Eight enabled [`column` entries](../accelerators/database-resources.md#column) in `@frames/@opentelemetry/views/logs/acceleration.resources.json` store `ResourceAttributes['k8s.cluster.name']`, `['k8s.container.name']`, `['k8s.deployment.name']`, `['k8s.namespace.name']`, `['k8s.node.name']`, `['k8s.pod.name']`, `['k8s.pod.uid']`, and `['deployment.environment.name']` of `otel_logs`, with either owner. The exporter's `__otel_materialized_*` columns satisfy the entries. Publication adds a stored column to a table that lacks one. With `noemata`, the entries for `k8s.namespace.name` and `k8s.pod.name` also declare a bloom filter index: publication adds it to those two columns, the exporter's columns of an adopted table included, and builds it for the existing rows. With `collector` the entries declare no index, and publication sends no statement to an `otel_logs` that has the exporter's columns.
- A metric table that an older exporter created has `DateTime64(9)` time columns and `MetricName String`, where the entries declare `DateTime` and `LowCardinality(String)`. With `noemata`, publication refuses such a table and does not adopt it: recreate it, or set `collect.schema` to `{ "collector": {} }`. With `collector`, the views read the table as it is, and `TimeUnix` holds nanoseconds there.
- The `@clickhouse`, `@otel_collector`, and `@noemata` packs read `otel_metrics_sum` and `otel_metrics_gauge` through `managed: false` entries that list the columns their views read. `collect.schema` enables those entries as it enables the pack's own.

## Settings

None beyond enabling — there's no `integrations.installed.opentelemetry` configuration.
