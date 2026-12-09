# ClickHouse — data schema

Status: **verified against a live ClickHouse 26.5** (every table, column,
and metric name below was checked with read queries on 2026-07-02; no
committed `frames/samples/clickhouse.jsonl` yet — the integration still
ships without an E2E harness, see [CONTRIBUTING.md](./CONTRIBUTING.md)).
The three sections 26.8 changed — `system.metric_log`,
`system.asynchronous_metric_log`, and the Prometheus endpoint — were
re-checked against ClickHouse 26.8.1 on 2026-08-31. Claims also trace to
ClickHouse upstream documentation, linked per table.

Two data paths exist. The **frame pack reads `system.*` directly** through
Noemata's database connection — that path is documented here as "source
tables". The **Prometheus pipeline** collects the managed server's metrics, or an
explicitly assigned external target. The standalone `sqlquery` receiver
collects errors only when the target is not the project database. These
pipelines are documented at the end. The view-layer semantics on top of the source
tables (scalar names, gotchas, query recipes) live in
[frames/README.md](./frames/README.md).

## Source tables — history logs

ClickHouse only creates a `*_log` table when its config section is
present. `noemata compose up` manages exactly this set with a 7-day TTL
(`MANAGED_SYSTEM_LOGS` in
[`write_config.ts`](../../../services/clickhouse/write_config.ts)):
`query_log`, `metric_log` (1 s collect interval),
`asynchronous_metric_log`, `part_log`, `error_log` (1 s),
`opentelemetry_span_log`. On an externally-provisioned server, verify
they're enabled.

### `system.query_log`

One row per query **event**: `QueryStart`, then `QueryFinish` /
`ExceptionBeforeStart` / `ExceptionWhileProcessing`. The views exclude
`QueryStart`. Source:
<https://clickhouse.com/docs/en/operations/system-tables/query_log>.

| Column                            | Type           | Notes                                                                                                        |
| --------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------ |
| `event_time`                      | DateTime       | Row time.                                                                                                    |
| `type`                            | Enum8          | Outcome event — cast to string before display.                                                               |
| `query_kind`                      | LowCardinality | `Select`, `Insert`, **`AsyncInsertFlush`** (server-side flush; carries the inserting `user` on 26.8), DDL, … |
| `query_duration_ms`               | UInt64         | Wall time.                                                                                                   |
| `read_rows` / `read_bytes`        | UInt64         | Source data touched.                                                                                         |
| `written_rows` / `written_bytes`  | UInt64         | INSERT payload — attributed to _both_ the client `Insert` and its flush; don't sum across kinds.             |
| `result_rows`                     | UInt64         | Rows returned.                                                                                               |
| `memory_usage`                    | UInt64         | Peak query memory.                                                                                           |
| `user` / `current_database`       | String         | Who / where.                                                                                                 |
| `interface`                       | UInt8          | 1 = native TCP, 2 = HTTP.                                                                                    |
| `client_name` / `http_user_agent` | String         | Client identity per interface.                                                                               |
| `normalized_query_hash`           | UInt64         | Literal-stripped shape hash. Exceeds JS safe integers — handle as a string.                                  |
| `exception_code` / `exception`    | Int32 / String | Failure detail; `394` = cancelled.                                                                           |
| `ProfileEvents`                   | Map            | Per-query counters, e.g. `OSCPUVirtualTimeMicroseconds` (CPU vs wall gap = waiting).                         |
| `tables`                          | Array(String)  | `db.table` touched — includes materialized-view targets.                                                     |

### `system.metric_log`

One snapshot row per second: `CurrentMetric_*` gauges and
`ProfileEvent_*` per-interval deltas (`avg()` ≈ per-second rate at the
managed 1 s cadence; `sum()` = exact window total at any cadence).
Metric-log columns vary by server version; referencing a missing column fails
with `UNKNOWN_IDENTIFIER`. For version-dependent counters, the view uses
`arrayElementOrNull([COLUMNS('^<column>$')], 1)` and declares the counters
`nullable: true`, so a missing column yields NULL. Levels cannot be nullable,
so the two statistics-cache levels use
`arraySum([0, COLUMNS('^<column>$')])`, which yields 0 when a column is absent.
These expressions cover query parse, analysis, plan-build and pipeline-build
events added in 26.7, and statistics-cache events and metrics added in 26.10.
Verified on ClickHouse 26.6.1 and 26.10.2.

**Schema type.** ClickHouse supports `wide` metric logs with one real column
per metric and `bucketed` logs with a `metrics` map plus `ALIAS` columns.
The stock 26.10.2.103 image uses the bucketed layout. The view explicitly
projects `COLUMNS('^(ProfileEvent_|CurrentMetric_)')` before computing window
functions; `SELECT *` alone omits alias columns. Both layouts expose the
same scalar names. Source:
<https://clickhouse.com/docs/en/operations/system-tables/metric_log>.

### `system.asynchronous_metric_log`

Row-per-metric gauge samples (`event_time`, `metric`, `value`), sorted
key `(metric, event_date, event_time)` — **always filter on `metric`** so
scans prune. From 26.8 the table also carries a `key` column: the
per-CPU-core and per-device metrics are logged as one row per key (CPU
core number, block device, network interface, disk name), and every other
metric has an empty `key`. Each metric name below is scalar and keeps an
empty `key` on 26.8 (verified), so the views need no `key` filter.
Metric names used (verified): `OSUserTimeNormalized`,
`OSSystemTimeNormalized`, `OSIOWaitTimeNormalized`, `OSUserTime`,
`OSSystemTime`, `MemoryResident`, `OSMemoryAvailable`, `OSMemoryTotal`,
`CGroupMemoryUsed`, `CGroupMemoryTotal`, `LoadAverage1`,
`FilesystemMainPathAvailableBytes/TotalBytes`,
`MaxPartCountForPartition`, `Uptime`. Source:
<https://clickhouse.com/docs/en/operations/system-tables/asynchronous_metric_log>.

### `system.part_log`

One row per part lifecycle event. Source:
<https://clickhouse.com/docs/en/operations/system-tables/part_log>.

| Column                   | Type            | Notes                                                                                                                                  |
| ------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `event_type`             | Enum8           | `NewPart`, `MergeParts` (+ paired `MergePartsStart` — count completions only), `MutatePart`, `RemovePart`, `MovePart`, `DownloadPart`. |
| `merge_reason`           | Enum8           | `RegularMerge`, `TTLDeleteMerge`, `TTLDropMerge` — retention shows up here.                                                            |
| `database` / `table`     | String          | Owner. ClickHouse's own `system` tables churn constantly — filter deliberately.                                                        |
| `rows` / `size_in_bytes` | UInt64          | Payload of the event (new-part size, merge output, …).                                                                                 |
| `duration_ms`            | UInt64          | Event wall time.                                                                                                                       |
| `peak_memory_usage`      | UInt64          | Merge/mutation memory high-water mark.                                                                                                 |
| `error` / `exception`    | UInt16 / String | Non-zero on failure.                                                                                                                   |

### `system.error_log` (ClickHouse ≥ 24.8)

Time series of server error counters: one row per error name per second
in which it fired — `event_time`, `code`, `error` (name), `value`
(occurrences in the interval), `remote`. Catches errors that never reach
`query_log` (merges, fetches, background jobs). Like every `*_log` table it
is created lazily on first write — here, the first error — so a fresh
server may not have it yet. Source:
<https://clickhouse.com/docs/en/operations/system-tables/system-error-log>.

### `system.opentelemetry_span_log`

Server-side execution spans for queries that arrived with a
`traceparent` (Noemata's client injects one — see "Query traces" in
[README.md](./README.md)): `trace_id` UUID, `span_id`/`parent_span_id`
UInt64, `operation_name`, `start_time_us`/`finish_time_us`, and an
`attribute` map whose root `query` span carries `clickhouse.query_id` —
the join key back to `query_log`. Source:
<https://clickhouse.com/docs/en/operations/system-tables/opentelemetry_span_log>.

## Source tables — state snapshots

Always present; read them unbound (they have no history).

- **`system.processes`** — running queries: `query_id`, `user`,
  `query_kind`, `elapsed`, `memory_usage`, `peak_memory_usage`,
  `read_rows`/`read_bytes`, `total_rows_approx` (optimizer estimate —
  progress denominator), `query`.
  <https://clickhouse.com/docs/en/operations/system-tables/processes>
- **`system.parts`** — one row per data part; `active = 1` is what
  queries read. Insert throttling triggers on **per-partition** active
  part counts (`parts_to_delay_insert` default 1000,
  `parts_to_throw_insert` default 3000).
  <https://clickhouse.com/docs/en/operations/system-tables/parts>
- **`system.merges`** — running merges/mutations with `progress` (0–1),
  `elapsed`, `num_parts`, `total_size_bytes_compressed`, `memory_usage`,
  `is_mutation`, `merge_algorithm`.
  <https://clickhouse.com/docs/en/operations/system-tables/merges>
- **`system.mutations`** — pending `ALTER UPDATE/DELETE`: `is_done`,
  `parts_to_do`, `latest_failed_part` + `latest_fail_reason` (non-empty =
  stuck). <https://clickhouse.com/docs/en/operations/system-tables/mutations>
- **`system.disks`** — `name`, `type`, `free_space`, `total_space` per
  configured disk. <https://clickhouse.com/docs/en/operations/system-tables/disks>
- **`system.tables`** — engine + `partition_key` / `sorting_key`
  metadata. <https://clickhouse.com/docs/en/operations/system-tables/tables>
- **`system.columns`** — per-column `data_compressed_bytes` /
  `data_uncompressed_bytes` — where schema effort pays off.
  <https://clickhouse.com/docs/en/operations/system-tables/columns>
- **`system.replicas`** — per replicated table: `is_readonly`,
  `is_session_expired`, `queue_size`, `absolute_delay`,
  `active_replicas`/`total_replicas`. Empty on non-replicated servers.
  <https://clickhouse.com/docs/en/operations/system-tables/replicas>
- **`system.errors`** — cumulative counters since server start: `name`,
  `code`, `value`, `last_error_time`, `last_error_message`, `query_id`
  (last offender). <https://clickhouse.com/docs/en/operations/system-tables/errors>
- **`system.warnings`** — the notes clickhouse-client prints at connect
  (`message`). <https://clickhouse.com/docs/en/operations/system-tables/warnings>

**Deliberately not read: `system.zookeeper_connection`.** The table only
exists on servers configured with ZooKeeper/Keeper (verified absent on a
Keeper-less 26.5), so a frame referencing it errors on single-node
deployments. Keeper health is read from `metric_log`'s
`CurrentMetric_ZooKeeperSession/Watch/Request` and
`ProfileEvent_ZooKeeperHardwareExceptions/UserExceptions`, which always
exist.

## OTel-emitted data (optional pipelines)

### `prometheus/clickhouse` → `otel_metrics_sum` / `otel_metrics_gauge`

Receiver: contrib `prometheus`. Source: ClickHouse's built-in
[`<prometheus>` HTTP handler](https://clickhouse.com/docs/en/operations/server-configuration-parameters/settings#prometheus).

Metric naming follows the handler:

| Prefix                      | Source                      | Type    |
| --------------------------- | --------------------------- | ------- |
| `ClickHouseProfileEvents_*` | system.events               | Counter |
| `ClickHouseMetrics_*`       | system.metrics              | Gauge   |
| `ClickHouseAsyncMetrics_*`  | system.asynchronous_metrics | Gauge   |

**Per-core and per-device async metrics carry a label from 26.8.** Before
26.8 the handler exported one flat series per key —
`ClickHouseAsyncMetrics_BlockReadBytes_sda`,
`ClickHouseAsyncMetrics_OSUserTimeCPU0`, and so on. From 26.8 each family
is one series with a key label, and the collector turns that label into a
datapoint attribute: `ClickHouseAsyncMetrics_BlockReadBytes` with
`Attributes['device'] = 'sda'`. Measured on 26.8.1 through
`otel/opentelemetry-collector-contrib:0.145.0`, a scrape carries 209
`ClickHouseAsyncMetrics_*` metrics of which 38 are keyed, against 888 flat
names on 26.7. The attribute keys are `cpu` (`OS*TimeCPU`), `device`
(`Block*`, `Network(Receive|Send)*`), `disk` (`Disk*`), and `channel`
(`AsyncLogging*QueueSize`); `Temperature*`, `CPUFrequencyMHz_*`, and `EDAC*`
are keyed the same way on hosts that expose those sensors. A dashboard or
alert that reads the old flat names finds nothing on a 26.8 server. To
keep them while migrating, set the server setting
`asynchronous_metrics_key_values_mode` to `legacy_names` (old names only)
or `both`; `SYSTEM RELOAD CONFIG` applies it without a restart.

The configured scrape job sets `ServiceName` and resource `service.name` to
`clickhouse`. With collector 0.160.0 and ClickHouse 26.10.2.103, resource
`service.instance.id` is the target's `host:port`, alongside `server.address`,
`server.port` and `url.scheme`. ProfileEvents arrive as monotonic cumulative
sums (`AggregationTemporality = 2`, `IsMonotonic = true`), with `StartTimeUnix`
at zero. `MetricUnit` is empty and microsecond values retain their source
unit. `ClickHouseMetrics_StatisticsCacheBytes` and
`ClickHouseMetrics_StatisticsCacheCells` arrive in `otel_metrics_gauge`.
The runtime views convert microseconds to seconds and calculate increases;
they never sum raw cumulative samples. See the
[runtime metric reference](frames/README.md#runtime-timing-and-statistics-metrics)
for phase names, wait semantics and reset limitations.

### `sqlquery/clickhouse` → `otel_logs`

Receiver: contrib
[`sqlqueryreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/sqlqueryreceiver),
driver `clickhouse` (native protocol, default `:9000`). One configured
query against `system.errors WHERE value > 0` produces one log record per
non-zero error code per collection interval.

| Field                           | Source column        |
| ------------------------------- | -------------------- |
| `Body`                          | `last_error_message` |
| `Attributes['code']`            | `code`               |
| `Attributes['name']`            | `name`               |
| `Attributes['value']`           | `value`              |
| `Attributes['last_error_time']` | `last_error_time`    |

## Open questions

- **Cluster-wide rollup.** `clusterAllReplicas(cluster, system.X)` would
  let one node serve a multi-replica dashboard. The views read
  single-node `system.*` today — fine for one shard, incomplete for
  sharded clusters.
- **Deep profiling logs.** `trace_log` (sampling profiler) and
  `processors_profile_log` (per-operator timing) are not in the managed set
  (see the TODO in `write_config.ts`); the query-shape frame could grow
  flamegraph/operator views once they are.
