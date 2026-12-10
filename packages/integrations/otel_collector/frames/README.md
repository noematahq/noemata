# @otel_collector — collector self-monitoring

Workflow defaults in this reference apply only when the deployment sets
`workflows.enabled: true` in `noemata.json` (default `false`; setup offers
`true`). Sync instances never schedule. Workflow overlays that you commit can
disable individual rules or configure the site-specific opt-ins.

Recommendation workflows attach `recommend: { title, body, name?, where?, attributes? }`
to a detection, optionally with alert lifecycle settings. Events use
`noemata.detection.<kind>`; recommendation attributes enrich the same event.
Use `emit.log.body` for custom event bodies and `recommend.body` for advice.
Detector `emit` and `alert.emit` independently replace or disable their defaults.
Identity-change properties use `change: { name, of, from, to }`.

Dashboards over the OTel Collector's own internal telemetry. The managed
collector (otelcol-contrib, pinned in `services/collector/defaults.ts`) routes
its internal metrics and logs back through its own OTLP receiver into
ClickHouse (`writeCollectorConfig` wires `service::telemetry`), every 30s. Any
other collector whose `service::telemetry` points at Noemata lands in the same
tables and shows up here too.

## Identity

Self-telemetry carries the collector SDK's default resource plus what our
pipeline adds:

- `ServiceName` is the collector binary's name by default (`otelcol-contrib` for
  the managed collector). Self-telemetry views include the upstream names
  `otelcol-contrib`, `otelcol`, and `otelcol-k8s`. `ServiceName` leads the
  metrics sort key, so the views retain primary-key pruning. Vendor builds and
  collectors that override `service.name` in
  `service::telemetry::resource` don't appear.
- `service.instance.id` — a fresh UUID per collector **boot**. Series identity
  includes it, so a restart opens a new series and a counter reset never reads
  as a negative step. A new instance id = a restart.
- `noemata.collector.instance` — stable identity that Noemata sets on managed
  collectors through `service.telemetry.resource`. The value is the worktree's
  ClickHouse database name, or `main` in the main tree. Older data has no value.
- `CollectorInstance` ("Collector") uses `noemata.collector.instance` when
  present. Otherwise it uses `<namespace>/<kind>/<name>` for a collector in a
  Kubernetes Deployment, StatefulSet or DaemonSet, such as
  `otel-demo/DaemonSet/otel-collector-agent`, built from `k8s.namespace.name`
  and `k8s.deployment.name`, `k8s.statefulset.name` or `k8s.daemonset.name`.
  Otherwise it uses `ServiceName`. The Kubernetes attributes require a
  `k8sattributes` processor on the self-telemetry path. List
  `k8s.statefulset.name` and `k8s.daemonset.name` under `extract.metadata`;
  by default, the processor extracts the namespace and Deployment name.
  `HostName` uses `k8s.node.name`, falling back to `host.name`. The system
  resource detector sets `host.name` to the pod name on Kubernetes.
- `service.version` — the collector distribution version, lifted as
  `CollectorVersion` by every signal view.
- `resource_detection` sets `host.name`, `host.arch`, and `os.type` on all data.

## Metric inventory (verified against live 0.151.0 data)

Every name below emits on collectors 0.158.0 and 0.166.0. Both versions were
run over the same self-telemetry loopback, and their instrument names were
compared. No names were dropped or renamed; `otelcol_exporter_in_flight_requests`
was the only addition, and no surface uses it. The measured figures are from
0.151.0.

From 0.159.0, `otelcol_exporter_queue_batch_send_size` records batch sizes
after batching when the exporter uses `sending_queue::batch`, as the generated
config does. `otelcol_exporter_enqueue_size` records request sizes as they enter
the queue and emits only at the `detailed` level. Compare names over OTLP
because the collector's Prometheus exporter adds suffixes and, as of 0.158.0,
drops `_total` and unit suffixes. Self-telemetry arrives over OTLP.

All counters are **cumulative** (`AggregationTemporality = 2`); never plot raw
`Value`. Every `*Delta` below is a `counter` measure and every `*Rate` a `rate`
measure over it (per series, divided by the series' own elapsed time, never the
bucket size). Counter `where` names the metric; the series identity is the
table's `identity`, so a collector restart (new `service.instance.id`) opens a
new series.

Counter values declare `nullable: false`: the source `Value`, histogram `Sum`,
and `Count` columns are non-nullable. Self-telemetry counters also declare
`monotonic: true`; SDK totals and batch-size sums/counts increase within the
full OTel identity and `StartTimeUnix` epoch. `HostCpuSecsDelta` reads the
external hostmetrics process stream and leaves monotonicity undeclared because
process identity and reset behavior depend on that receiver.

`otel_metrics_sum` (data-point attributes in parentheses):

- `otelcol_receiver_{accepted,refused,failed}_{spans,metric_points,log_records}`
  (`receiver`, `transport`) — push **and** scrape receivers report these;
  `transport` is `''` for pull receivers (filelog). Refused = pushed back to
  the sender (memory_limiter backpressure); failed = accepted but errored
  downstream.
- `otelcol_scraper_{scraped,errored}_metric_points` (`receiver`, `scraper`) —
  scrape detail for hostmetrics / docker_stats.
- `otelcol_exporter_sent_{spans,metric_points,log_records}` (`exporter`), plus
  `send_failed_*` and `enqueue_failed_*` — **absent until the first failure**
  (SDK counters only export once recorded), so failure scalars read 0/NULL on
  a healthy collector. Measured: `send_failed_*` has no rows at all over 30
  days, and `enqueue_failed_metric_points` is the only failure counter here
  that ever carried signal (peak 11,111).
- `otelcol_processor_{incoming,outgoing}_items` (`processor`, `otel.signal`) —
  the universal per-processor flow; `Signal` prefers `otel.signal` and falls
  back to the metric-name suffix.
- `otelcol_processor_memory_limiter_{accepted,refused}_{spans,metric_points,log_records}`
  — the memory limiter's own counts, read by `memory_limiter_engaged`.
- `otelcol_process_{uptime,cpu_seconds,runtime_total_alloc_bytes}` — per
  process; `otelcol_fileconsumer_{open,reading}_files` (non-monotonic levels,
  no attributes — only distinguishable per instance).

**A zero here is usually a true zero, not a broken expression.**
`otelcol_receiver_failed_*`, `otelcol_receiver_refused_*` and
`otelcol_scraper_errored_*` are all present and reporting but sum to **0**
(re-verified over 24 h).

`otel_metrics_gauge`:

- `otelcol_exporter_queue_{size,capacity}` (`exporter`, `data_type` ∈
  logs/metrics/traces) — lifted as `QueueSignal`. Capacity is **uniform at
  1000** across every `(instance, exporter, data_type)` series (12 series
  measured, one distinct value), so `QueueSizePeak / QueueCapacityPeak` (both
  `level` measures, `reduce: max`, `combine: max`) over a window is exactly the
  worst per-series utilization, which is what the overview's `Peak queue`
  reads. Each queue measure reduces per series before combining, so numerator
  and denominator cover the same series; independent `argMaxIf`s over a group of
  several series return one series' value each and can straddle two series.
- `otelcol_process_memory_rss`, `…_runtime_heap_alloc_bytes`,
  `…_runtime_total_sys_memory_bytes`.

`otel_metrics_histogram`:

- `otelcol_exporter_queue_batch_send_size` (`exporter`) — the sizes sent by
  exporter queue batching. `BatchSendSizeAvg` also reads the legacy
  `otelcol_processor_batch_batch_send_size` (`processor`) so history recorded
  before queue batching remains visible. Both histograms are cumulative
  (`AggregationTemporality = 2`, one `StartTimeUnix` per boot), so the mean divides the `BatchSendSumDelta` and `BatchSendCountDelta`
  counters.

Host view of the process (when the hostmetrics integration collects):
`process.cpu.time` (by state), `process.memory.{usage,virtual}`,
`process.threads`, `process.open_file_descriptors` under
`ServiceName = ''` with `process.executable.name` set to `otelcol-contrib`,
`otelcol`, or `otelcol-k8s`. The host metrics provide thread counts, virtual
memory, and file descriptor counts that self-telemetry lacks. The view binds
these metrics through the `host_process_metrics` `timeseries` alias. The alias
reads raw `otel_metrics_sum` with the `otel_metrics_sum` identity, so the pack
renders without an `@hostmetrics` import; the panel reads empty when that
integration is absent. Per-process samples carry per-PID timestamps. The
`level` measures use `reduce: max` and `combine: sum` to calculate each series'
peak and then sum the peaks.

`otel_logs`: the collector's own zap output, exported via
`service::telemetry::logs::processors` (same OTLP loop). Scope names are the
Go logger names. stderr → `.data/log/collector.log` remains the out-of-band
fallback when the pipeline itself is down.

## Views

- `views/metrics_sum` — scope + `CollectorVersion` + attribute lifts + per-family
  `counter`/`rate` measures (accepted/refused/failed, sent/send-failed/enqueue-failed,
  scraped, processor in/out, CPU, allocation), `level` measures `UptimeSeconds`
  (`latest`, `max`) and `OpenFiles` (`latest`, `sum`), and the per-instance
  `InstanceCollector`, `InstanceHostName`, `InstanceVersion` aggregates.
- `views/metrics_gauge` — `CollectorVersion` and `level` measures:

  | Measure                              | Metric                                           | `reduce` / `combine` |
  | ------------------------------------ | ------------------------------------------------ | -------------------- |
  | `QueueSizeLatest`, `QueueCapacity`   | `otelcol_exporter_queue_{size,capacity}`         | `latest` / `sum`     |
  | `QueueSizePeak`, `QueueCapacityPeak` | `otelcol_exporter_queue_{size,capacity}`         | `max` / `max`        |
  | `MemoryRssBytes`                     | `otelcol_process_memory_rss`                     | `avg` / `avg`        |
  | `HeapAllocBytes`                     | `otelcol_process_runtime_heap_alloc_bytes`       | `avg` / `avg`        |
  | `SysMemoryBytes`                     | `otelcol_process_runtime_total_sys_memory_bytes` | `avg` / `avg`        |
  | `MemoryRssPeakSum`                   | `otelcol_process_memory_rss`                     | `max` / `sum`        |

  `QueueUtilization` (`QueueSizeLatest / nullif(QueueCapacity, 0)`) and
  `QueueUtilizationPeak` (`QueueSizePeak / nullif(QueueCapacityPeak, 0)`) are
  ratios of two levels.

- `views/metrics_histogram` — `CollectorVersion` and batch send sizes (`counter` measures over `Sum` and `Count`).
- `views/logs` — the collector's own logs with `CollectorVersion`, plus `LogComponent`: the Go package
  that wrote the line (`otlpreceiver`, `exporterhelper`, `memorylimiter`),
  read out of `code.file.path`. It is the only per-component discriminator the
  collector emits — `ScopeName` is the constant
  `go.opentelemetry.io/collector/service` on every record — so it is what the
  component drawers filter on, and lines from the shared pipeline helpers land
  under the helper rather than under a configured component id. It resolves on
  every row: 0 blanks of 1869 across 8 components (re-verified: 0 of 206 over
  24 h, 12 distinct paths).
- `views/collector` — the four collector-telemetry views stacked, plus the
  `host_process_metrics` `timeseries` alias (raw `otel_metrics_sum`, the hostmetrics
  scraper's view of the collector process; `HostCpuSecsDelta` is a `counter`,
  `HostRssBytes`, `HostVirtualBytes`, `HostThreadsPeak`, `HostOpenFdsPeak` are `level`
  measures, `HostOwner` and `HostCommand` are `any` aggregates) and `k8s_metrics_gauge` (raw
  `otel_metrics_gauge`, narrowed to `k8s.*` metric names without a service-name
  filter); the hub's view. `views/collector/tables.resources.json` declares
  both raw tables as `managed: false` entries. Each entry lists the columns
  its aliases read, and the `@opentelemetry` pack declares the tables.
  Both entries take `enabled` from the `@opentelemetry` pack's template, so
  they are disabled when `collect.schema` names `collector`. The aliases can live
  beside the imported `metrics_sum` alias in one view because the pack's
  semantic alias names never equal a physical table name — the sibling-CTE
  capture pair (#444/#448) requires an alias literally named
  `otel_metrics_sum`, which no longer exists here.

Multi-collector semantics: series keys embed `ServiceInstanceId`, so deltas are
correct across collectors and restarts; `UptimeSeconds` reads each
series' latest sample and takes the most recently started collector (the overview KPI drops when any collector restarts), and `OpenFiles`
and the queue levels add the collectors' latest readings. Every tab has an instance filter, and the Process tab lists every
instance.

**Collector scrapes are not timestamp-aligned across instances** — every one of
711 timestamps in a 6 h window carried exactly one instance — so the snapshot
idiom (`sumMap` by `TimeUnix`) silently collapses to whichever collector holds
the latest timestamp. A fleet level sums each series' peak instead
(`MemoryRssFleetPeak` over the `MemoryRssPeakSum` `level` measure, `max` then
`sum`, as `HostRssBytes` does per PID);
`nullif(…, 0.)` keeps an empty window blank rather than `0 B`. This matters
routinely: up to **5** instances report per day and **2** run concurrently, and
a single-series `argMaxIf` read 570.1 MB against a 704.5 MB fleet footprint
(−19%).

## Pages

Pipeline rows expose `Receiver`, `Transport`, `Signal`, `Scraper`, `Processor`, `Exporter`, and `QueueSignal`. Use these field names in drawer expressions and query parameters.

`index.page.json` — hub whose four sections are routes
(`@otel_collector/<section>`):

- **Overview** — the alerts and changes of the pack's rules on one rail, KPI
  strip (uptime, in/s, out/s, failed items, queue, memory,
  collectors), in/out stacked by signal, failure rates, queue utilization,
  recent collector errors.
- **Pipeline** — receivers → scrapers → processors → exporters → sending queues
  (+ export batch size), in flow order. Every row opens a drawer with the
  component's facts, its own rate trend, and the log lines it wrote.
- **Logs** — severity volume + filterable stream with drawer detail (record
  facts, attributes, everything the same component logged, ±2 min).
- **Process** — memory / CPU / allocation-rate / open-files charts (CPU and
  allocation take a per-collector breakdown), the per-instance table, and the
  host's outside view of each collector process (the `host_process_metrics`
  table); both tables open a drawer.

## Detection rules (`detectors.workflows.json`)

Every collector rule groups by `ServiceName` and sets `observed_route` to
`@opentelemetry/services/{ServiceName}`. Detections appear on the service page
of the collector that reported them, such as `otelcol-contrib` or `otelcol-k8s`.
Collector identity is `(HostName, CollectorInstance)`. A workspace label such as
`main` can occur on multiple hosts, and a workload can run on multiple nodes.
Two workloads with the same name in different namespaces, or of different
kinds, have different identities. Replicas of one Deployment on the same node
share an identity. Collector workflows skip collectors that report neither `k8s.node.name` nor `host.name`
and emit `host/collector` subject names. The receiver-metric recommendation
identifies Kubernetes metric families and sets no `observed_route`.

The receiver recommendation reads `k8s_metrics_gauge`. It requires sibling
metrics from the same family before identifying missing node-condition, Job
failure, or DaemonSet desired-count metrics. A sample with value zero establishes
presence; an entirely absent family does not establish disabled collection.
All three families are counted in one scan. The September 7 replay persisted
one successful daily run with a 2533ms p95 (replay
`6f982f7c-a404-4437-a469-a918e89248a1`); this is a single-sample measurement.
The recent-window manual cross-check completed in 928ms.

Fleet currency compares numeric release components and prerelease identifiers,
orders a prerelease below its release, and ignores build metadata.
The seven-day grace is keyed by host and collector instance; version changes do not reset it.

Restart churn counts restarts per host and collector instance over one hour.
A restart is either an uptime decrease between consecutive samples of one
process (`service.instance.id`) or a replacement process whose first uptime is
lower than the last uptime of the process that stopped before it. The query
compares a new process with the process whose last sample is latest before the
new process starts. Concurrent replicas are not compared. A preceding hour
supplies baseline samples at the window boundary; restarts before the evaluated
hour do not count. The `threshold` parameter is the maximum tolerated count
(default 1), so two restarts fire. A new process ID alone does not establish a
restart. Collectors without host identity are excluded.
The September 7 replay persisted 24 unique successful hourly runs with a 5153ms
p95 (replay `a6581019-ec5c-4c7c-8bb6-0f0ae14393e6`). The recent-window manual
cross-check completed in 380ms.

Queue-pressure alerts are keyed by host, collector, service instance, exporter, and
signal. Capacities from other collectors or process incarnations do not share
the denominator. Different-capacity, cross-host, and process-restart cases are
covered by integration tests.

Queue-sizing recommendations calculate each process's hourly utilization before
counting distinct pressured hours per host, collector, exporter, and signal. Multiple
processes under pressure in the same hour count once. Missing or zero capacity
does not establish pressure. Its September 7 replay persisted one successful
daily run with a 1763ms p95 (replay `e5023b64-aade-4f90-ae12-e85e08a00c80`).
This is a single-sample measurement.

The September 7 historical replay of `collector_outdated` persisted one successful daily
run with a 1626ms p95 in `noemata_wt_noemata20` (replay `036bf6de-9fa5-4e15-bc70-69bc57b5c2e3`).
This is a single-sample measurement.

The September 7 replays of `memory_limiter_engaged` and
`collector_version_changed` each persisted 24 unique successful hourly runs.
Their p95 durations were 3977ms (replay `c75ba404-ad3e-4856-99b1-74b29285cd76`)
and 5686ms (replay `5dfdec63-c3ef-4c92-ba6e-49ea2375792c`), respectively.
The `new_collector` replay persisted 96 unique successful runs with a 5068ms
p95 (replay `ee68155a-f667-49a4-9a70-31ef4b7ede63`).

The following host-scoped September 7 replays each persisted 288 unique runs
with zero failures in `noemata_wt_noemata20`. Every p95 is below 30 seconds,
the 10% cost limit for their five-minute cadence. Evaluation times advance
without cadence sleeps; durations measure real execution time.

| Workflow                      | p95 (ms) | Replay ID                              |
| ----------------------------- | -------: | -------------------------------------- |
| `collector_dropping_data`     |     5647 | `d72cf098-5dcb-4bea-8e10-db60f34b0583` |
| `collector_queue_pressure`    |     4695 | `c44f6547-946c-4743-bbc9-ebe31a4d66f2` |
| `collector_throughput_change` |     8856 | `2f54d401-494e-42ff-914c-5d91cc1bc3da` |
| `collector_gone`              |     6063 | `c7137275-9461-43f2-aade-154c8e9a30b0` |

Recent 24-hour-window manual checks completed without failures. These are
query-cost cross-checks, not scheduled-run p95 measurements.

| Workflow                      | Manual duration (ms) |
| ----------------------------- | -------------------: |
| `collector_dropping_data`     |                 3518 |
| `collector_queue_pressure`    |                 1345 |
| `new_collector`               |                 2817 |
| `collector_throughput_change` |                 1678 |
| `collector_gone`              |                 5212 |
| `collector_version_changed`   |                 6681 |
| `memory_limiter_engaged`      |                  643 |
| `queue_undersized`            |                  727 |
| `collector_outdated`          |                 1253 |

`detectors.workflows.json` defines each rule. A rule with parameters uses a template in `workflows.templates.json`; every other rule holds its `execute` inline. The `Default` column records whether each workflow runs after installation and what it records. Rules marked with † need a deployment-specific threshold and remain disabled. A `detectors.workflows.overrides.json` overlay can change `enabled` and `schedule`. It can change template parameters or replace inline `execute` logic.

Ten rule guides embed evidence cells between **Levels** and **Next steps**. The
rules observe the `otelcol-contrib` service page, so each cell switches to the
`@otel_collector` hub frame and filters by the host and collector instance the
instance names, read through `detection_group`. `guides.templates.json` holds
the templates: `instance_failures`, `instance_exporters`,
`instance_receivers`, `queue_utilization` (also by exporter and signal),
`instance_throughput` (by signal), `instance_memory`, `instance_uptime`,
`memory_limiter_refusals`, `instance_logs`, and `instance_processes`. Charts
shade the firing windows. `receiver_metric_disabled` keeps a prose guide. The
**Next steps** paragraphs link the hub tabs with `frame:` links.

| Rule                          | Default        | Kind           | Variant    | Behavior                                                                                                                            |
| ----------------------------- | -------------- | -------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `collector_dropping_data`     | on · fault     | fault          | threshold  | any refused, receiver-failed, send-failed, enqueue-failed, or scraper-errored points for two runs                                   |
| `collector_queue_pressure`    | on · fault     | fault          | threshold  | queue peak > 80% of capacity per collector, process, exporter, and signal; resolves under 50%                                       |
| `collector_restart_churn`     | on · fault     | fault          | threshold  | at least two process restarts per host and collector instance in 1h                                                                 |
| `collector_throughput_change` | on · change    | change         | changes    | accepted throughput steps down per (collector, signal)                                                                              |
| `new_collector`               | on · change    | change         | appears    | a collector instance appears for the first time in 14d                                                                              |
| `collector_gone`              | on · change    | change         | disappears | a collector instance is absent for three runs; forgotten after 7d                                                                   |
| `collector_version_changed`   | on · change    | change         | appears    | a (collector, version) tuple appears for the first time in 30d                                                                      |
| `memory_limiter_engaged`      | on · recommend | recommendation | threshold  | the memory limiter refuses any item over 1h; recommends raising its limit or collector memory hourly                                |
| `queue_undersized`            | on · recommend | recommendation | threshold  | queue peak exceeds 50% of capacity in at least six hourly buckets over 24h; recommends raising the queue size daily                 |
| `collector_outdated`          | on · recommend | recommendation | threshold  | a collector version trails the newest version in the fleet for seven daily runs                                                     |
| `receiver_metric_disabled`    | on · recommend | recommendation | threshold  | node pressure condition, Job, or DaemonSet metrics are absent while a sibling metric in that family flows; recommends enabling them |

Transitions carry the [detection record convention](/docs/reference/alert-events)
with `subject.type` = `collector`.

## Known limits (read before trusting a number)

- **Retention is 7 days** on all four tables, so a comparison window older than
  7 days reads no rows. The default `now-1h` window compares against one day
  earlier, which is well inside the retention.
- **The host's view of the collector process is the pack's expensive panel.**
  `host_process_metrics` scans ~890k rows / ~1.45 s per 1 h window because
  `ResourceAttributes['process.executable.name']` is a Map lookup and cannot
  prune. Narrowing it with `MetricName IN (…)` was measured and rejected —
  892,832 → 889,873 rows while `read_bytes` rose 28.9 → 47.7 MB, since the extra
  column read costs more than the pruning saves. Fixing it needs DDL. The host table and CPU chart select `HostCpuCores`, a `rate` whose cumulative source counter declares no `monotonic: true`, which no rollup serves; `host_processes` stores the PID drawer's memory chart (`HostRssBytes`, `HostVirtualBytes`) and the thread and descriptor columns.

## Resources

The pack ships an `acceleration.resources.json` file in the folder of each view
frame whose tables the entries are bound to:

- `@frames/@otel_collector/views/metrics_sum/`,
  `@frames/@otel_collector/views/metrics_gauge/` and
  `@frames/@otel_collector/views/metrics_histogram/` hold the stored columns
  and the rollup of their table: `collector_sums`, `collector_gauges` and
  `collector_batches`.
- `@frames/@otel_collector/views/logs/` holds the `logs_*` stored columns.
- `@frames/@otel_collector/views/collector/` holds the `host_processes` rollup
  of `host_process_metrics`.

`views/collector.frame.json` imports the four signal views. `index.frame.json`
imports `@otel_collector/views/collector`, so pack pages reach entries from all
five files through their view chains. Every entry ships with `enabled: false`;
a disabled entry is validated and is not installed. Enable entries in an
`acceleration.resources.overrides.json` file beside the pack file that declares
them, such as
`@frames/@otel_collector/views/metrics_sum/acceleration.resources.overrides.json`.
The integration install preserves override files. An override entry can set
`enabled` alone. An override entry with the same kind key replaces the fields
it names, including the full `rollup.variants` object. For example, this
`views/metrics_sum/acceleration.resources.overrides.json` enables one stored
column and one rollup:

```json
{
  "resources": {
    "metrics_sum_receiver": { "enabled": true },
    "collector_sums": {
      "enabled": true,
      "rollup": {
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "1h": { "grain": "1h", "retention": "400d" }
        }
      }
    }
  }
}
```

The identity of a resource is `<file path>#<key>`, such as
`@frames/@otel_collector/views/metrics_sum/acceleration.resources.json#collector_sums`.

Stored columns (`column` entries named `<table>_<attribute key>`):

- `metrics_sum_*` — `noemata_collector_instance`, `service_version`,
  `receiver`, `transport`, `exporter`, `processor`, `scraper`, `otel_signal`.
- `metrics_gauge_*` — `noemata_collector_instance`, `service_version`,
  `exporter`, `data_type`.
- `metrics_histogram_*` — `noemata_collector_instance`, `exporter`,
  `processor`.
- `logs_*` — `noemata_collector_instance`, `service_version`.

The `@opentelemetry` pack declares the shared `service_instance_id`,
`host_name`, and `k8s_node_name` columns in
`@opentelemetry/views/<table>/acceleration.resources.json`. It also declares
`logs_service_instance_id` for the logs table. Enable those entries with this
pack's entries for the same table.

Rules for the stored columns:

- View tables read an enabled, installed stored column when their scalars, aggregates or `where` use its expression. A query that writes the expression itself also reads the stored column when it reads raw rows, except inside a lambda, subquery or `WITH` entry, or in an unaliased select item. A table-qualified expression also reads the source map.
- Enable the stored columns of a table as a set. A query reads the whole attribute map unless every subscript it reads is stored, so a partial set gives no gain and can be slower.
- Each measure reads `ResourceAttributes` and `Attributes` to build its series key. Stored columns did not speed up the measured collector pages.
- The pack ships no log projection. A `SELECT *` projection on the logs table does not contain stored columns and cannot serve queries that read them.
- No skip-index entries ship. On a stored column an index pruned granules without reducing CPU in every case measured on a copy of live data.

Each rollup entry ships the variants `1m` kept 7 days, `5m` 30 days, `15m` 90
days and `1h` 400 days. A cumulative `counter`, a
`rate` and a per-series `level` fold per series, so those rollups store the
table's identity (`ServiceName`, `ResourceAttributes`, `MetricName`,
`Attributes`) as dimensions, plus `StartTimeUnix` for counters. Every row scalar
the queries group or filter by (`Receiver`, `Signal`, `HostName`,
`CollectorInstance`, `ServiceInstanceId`, …) is computed from those columns.

| Entry               | From                   | Dimensions                      | Stores measures for                                                                                                                                                               |
| ------------------- | ---------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collector_sums`    | `metrics_sum`          | table identity, `StartTimeUnix` | open files chart, `collector_dropping_data`, `collector_throughput_change`, `memory_limiter_engaged` and `collector_gone` detectors (`FirstSeen`, `LastSeenAt`)                   |
| `collector_gauges`  | `metrics_gauge`        | table identity                  | queue charts and table, process memory charts, `collector_queue_pressure`, `new_collector` and `collector_version_changed` detectors (`FirstSeen`, `LastSeenAt`, `LatestVersion`) |
| `collector_batches` | `metrics_histogram`    | table identity, `StartTimeUnix` | export batch size                                                                                                                                                                 |
| `host_processes`    | `host_process_metrics` | table identity, `StartTimeUnix` | host view of the collector process                                                                                                                                                |

Rollup coverage:

- A query level reads an enabled, installed rollup when it names only the rollup's dimensions and stored measures and holds its `where` ("How queries read resources" in `@frames/@noemata/docs/accelerators/database-resources.md`). A query can write an aggregate inline under an alias and read the rollup when the rollup stores the required states for a listed measure. If the rollup stores only the aggregate without its `If` condition, the condition must read dimensions. A whole inline `WHERE` condition or `GROUP BY` expression can read the dimension that stores its definition. A `WHERE` condition that matches a condition in the rollup's `where` is dropped. Other inline expressions read raw rows.
- The rollups store the measures of the queue and memory charts, the queue table, export batch size, open files and the detectors listed in the table.
- `collector_sums` stores the counter states of `AcceptedRate`, `RefusedRate`, `ReceiverFailedRate`, `SentRate`, `SendFailedRate`, `EnqueueFailedRate`, `ScrapedRate`, `ProcInRate`, `CpuUtilization` and `AllocRate`, whose counters declare `nullable: false` and `monotonic: true`. A query that names one of these rates reads `collector_sums` when it groups and filters by values constant within each series, apart from the time bucket. `HostCpuCores` reads raw rows: its cumulative counter declares no `monotonic: true`.
- Log tables select the raw `Timestamp`. The `@opentelemetry` `app_logs` rollup stores log volume by severity, so the pack ships no log rollup.
- `collector_restart_churn` (window function), `collector_outdated` (lambda in the version key), `queue_undersized` (`toStartOfHour` without a time zone) and `receiver_metric_disabled` (`arrayJoin` of a tuple array) have no rollup.
