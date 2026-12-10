# ClickHouse — data reference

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

The `@clickhouse` pack exposes ClickHouse system tables and scraped metrics as views and
provides dashboards for the connected server. Frames query the project database
directly. This reference lists each view's tables, scalars, and measure limits.
Existing readings were checked on a single-node ClickHouse 26.8.10.6 server.
Query, part, metric, error and replica totals were compared with direct queries
on a three-replica ClickHouse Cloud 26.6.1 service.
Runtime timings and scraped metrics were checked on an isolated 26.10.2.103
server with the contrib collector 0.160.0.
Prometheus metrics are collected by each managed project's collector, or by the
single central collector in the GCP/local demos. External database connections
do not start another scraper. Configure an external metrics target explicitly
in `integrations.installed.clickhouse.prometheus`, or set it to `false` to
leave collection to another owner. These metrics duplicate the server work
represented by system-table readings; do not add the two sources together.
Collector metric names and attributes are described in [../DATA.md](../DATA.md).

## Where the data comes from

Two kinds of `system.*` tables feed the views:

1. **History logs** are append-only `system.*_log` tables. A log table exists
   only when the server config enables it, and ClickHouse creates it on the
   first write. `noemata compose up` enables `query_log`, `metric_log` (1 s cadence),
   `asynchronous_metric_log`, `part_log`, `error_log` (1 s cadence),
   `opentelemetry_span_log`, `query_views_log`, `asynchronous_insert_log`, and
   `crash_log`, each with a 7-day TTL. It sets
   `prepare_system_log_tables_on_startup` to create every configured log table
   at startup. `error_log` needs ClickHouse 24.8 or later. On a server that
   Noemata did not provision, check that each log exists and read its TTL from
   `system.tables.engine_full`. Without startup preparation, `crash_log` is
   created after a crash or `SYSTEM FLUSH LOGS`; `crash_events` fails while the
   table is missing.
   The views read each history log through the inline view of the same name
   in `views/<view>/system_logs.resources.json`. Each log has three entries:
   - `<log>` reads `merge('system', '^<log>(_[0-9]+)?$')`. After a
     schema upgrade, ClickHouse renames the old table to `<log>_<n>` and retains
     it. Its rows remain readable until their TTL expires. This entry is
     enabled for every log except `metric_log`.
   - `<log>_current` reads only `system.<log>`. Rows written before the last
     schema upgrade are excluded from the views. This entry is enabled only
     for `metric_log`.
   - `<log>_all` (disabled) reads `system.all_<log>`, which ClickHouse 26.10
     creates over the same tables as the `merge` entry.

   To switch sources, enable one entry and disable the currently enabled
   entry with `noemata resource enable` and `noemata resource disable`. On the
   demo (ClickHouse 26.10, one replica, with every older version empty), the
   `merge` entry added 4–9 ms to a query that reads no rows. `metric_log` has
   higher costs: ClickHouse retains eight renamed versions on the demo, each
   with about 2,000 columns. A 4-hour `server_metrics` panel used 520 ms of
   CPU through `metric_log` and 48 ms through `metric_log_current`.
   `opentelemetry_span_log` reads about 20 times as many rows through `merge`,
   because the older version has a different sorting key. A `ProfileEvent_*`
   alias of the bucketed `metric_log` reads the whole `metrics` map when the
   query goes through `merge`, `system.all_metric_log`, or
   `clusterAllReplicas`: 10 MiB instead of 48 KiB, and 250–420 ms instead of
   26–57 ms, for an hour of one event. Only `metric_log_current` without a
   cluster reads the map key alone.

   Each entry's `from` uses the `system_source` template in
   `clickhouse.templates.json`, which reads the revision's
   `db.clickhouse.cluster` setting with `@expr/from_settings`. With a cluster
   (`default` unless configured), the source is wrapped in
   `clusterAllReplicas(_cluster_name, …)` and reads every replica. Queries that
   do not group by `Host` combine rows from every replica. With
   `db.clickhouse.cluster: false`, the source reads only the connected server.
   A missing configured cluster causes clustered reads to fail with
   `CLUSTER_DOESNT_EXIST`.

2. **State tables** are snapshots of the current state: `processes`, `merges`,
   `mutations`, `parts`, `detached_parts`, `tables`, `columns`, `disks`,
   `settings`, `server_settings`, `merge_tree_settings`, `replicas`, `errors`,
   `warnings` and `asynchronous_metrics`. These aliases have no timestamp; the
   page time range does not filter them. The dashboards read current state with
   `@expr/unbound_query`.

The views do not read `system.zookeeper_connection`. Keeper readings come from
`server_metrics` (`KeeperSessions`, `KeeperWatches`, `KeeperRequests`,
`KeeperHardwareExceptionCount`, `KeeperUserExceptionCount`).

## The views

Six base views define every table alias and scalar:

| View                           | Table alias                | Source                                             |
| ------------------------------ | -------------------------- | -------------------------------------------------- |
| `@clickhouse/views/queries`    | `queries`                  | `query_log` inline view                            |
|                                | `selects`                  | `queries` with kind `Select`                       |
|                                | `inserts`                  | `queries` with kind `Insert`                       |
|                                | `insert_flushes`           | `queries` with kind `AsyncInsertFlush`             |
|                                | `insert_executions`        | flushes and sync inserts                           |
|                                | `running_queries`          | `processes_by_host` inline view                    |
|                                | `query_spans`              | `opentelemetry_span_log` inline view               |
|                                | `view_executions`          | `query_views_log` inline view                      |
|                                | `async_inserts`            | `asynchronous_insert_log` inline view              |
| `@clickhouse/views/metrics`    | `server_metrics`           | `metric_log` inline view (timeseries)              |
|                                | `host_metrics`             | `asynchronous_metric_log` inline view (timeseries) |
|                                | `current_metrics`          | `asynchronous_metrics_by_host` inline view         |
| `@clickhouse/views/parts`      | `parts`                    | `system.parts`                                     |
|                                | `part_events`              | `part_log` inline view                             |
|                                | `running_merges`           | `merges_by_host` inline view                       |
|                                | `mutations`                | `system.mutations`                                 |
|                                | `detached_parts`           | `detached_parts_by_host` inline view               |
|                                | `host_parts`               | `parts_by_host` inline view                        |
|                                | `host_tables`              | `tables_by_host` inline view                       |
|                                | `host_merge_tree_settings` | `merge_tree_settings_by_host` inline view          |
| `@clickhouse/views/catalog`    | `tables`                   | `system.tables`                                    |
|                                | `columns`                  | `system.columns`                                   |
|                                | `disks`                    | `disks_by_host` inline view                        |
|                                | `settings`                 | `system.settings`                                  |
|                                | `server_settings`          | `system.server_settings`                           |
|                                | `host_server_settings`     | `server_settings_by_host` inline view              |
|                                | `merge_tree_settings`      | `system.merge_tree_settings`                       |
|                                | `replicas`                 | `replicas_by_host` inline view                     |
| `@clickhouse/views/errors`     | `error_events`             | `error_log` inline view                            |
|                                | `crash_events`             | `crash_log` inline view                            |
|                                | `error_totals`             | `errors_by_host` inline view                       |
|                                | `warnings`                 | `warnings_by_host` inline view                     |
| `@clickhouse/views/prometheus` | `prometheus_counters`      | `otel_metrics_sum` (timeseries)                    |
|                                | `prometheus_gauges`        | `otel_metrics_gauge` (timeseries)                  |

The `@clickhouse` frame imports the tables its pages, workflows, and resources
read. Queries can address those aliases with the scalars listed below.
Timestamped tables use the page time range.
`{Name:Type}` placeholders resolve from context, including route parameters and
state.

Conventions that hold across the views:

- **Replica scope follows `db.clickhouse.cluster`.** With a cluster set, the
  history log aliases and the per-host state tables read every replica; the
  other system aliases read the connected server's local tables. Log aliases
  have a `Host` scalar (`hostname`).
  Prometheus aliases cover the targets stored in the connected OTLP tables;
  filter `ScrapeTarget`, `ScrapeJob` and `ScrapeCluster` to select a deployment.
- **`Database` and `Table` name the table a row is about.** The session
  database of a query is `CurrentDatabase`.
- **Counts end in `Count` and sums of a row scalar end in `Total`.** Counts
  return `UInt64`.
- **Quantiles use `quantileDD(0.01, q)`** with 1% relative error. The function
  returns the same value on every run.
- **Titles and formats are looked up by scalar name across the whole view.**
  The last table that declares a name supplies its title and format. A name
  declared on several tables therefore carries the same title and format on
  each of them.
- **An aggregate name has one definition across the views.** A query above
  the table level that names an aggregate two imported tables define
  differently fails with a conflicting-definitions error. Aggregates that
  differ between tables carry the table in their name, for example
  `ViewDurationP95` on `view_executions` and `DefinedTableCount` on `tables`.

## Queries (`queries`, `selects`, `inserts`, `insert_flushes`, `insert_executions`)

`queries` reads `system.query_log` without its `QueryStart` rows and without
the sub-queries that a distributed query sends to other shards
(`is_initial_query = 0`). Each query therefore has one row, and `QueryCount`
is `count()`. `selects`, `inserts`, and
`insert_flushes` are `queries` filtered to one `query_kind`, and every
`queries` scalar is available on them. Read per-kind latency from the derived
tables: `DurationP95` on `selects` is the SELECT p95.

- **Inserts that write.** `insert_executions` holds the queries that write an
  insert's blocks and run its materialized views: async insert flushes and
  sync inserts. `IsAsyncInsert` (`ProfileEvents['AsyncInsertQuery'] > 0`)
  marks a client insert that an async insert buffer accepted; its views run
  in the flush. `ViewNames` lists the views an insert ran, cascades included,
  and `ViewCount` counts them.

- **Outcome.** `Outcome` is `finished`, `cancelled` (exception code 394),
  `failed before start` (the server rejected the query before it ran: parse,
  permission or quota errors) or `failed`. `IsException` matches both
  exception row types.
  `IsCancelled` is an exception with code 394, and `IsFailed` is an exception
  with any other code. `FailedQueryCount`, `FailedBeforeStartCount`,
  `FailedWhileProcessingCount` and `FailureRate` exclude cancellations;
  `CancelledQueryCount` counts them. On one server, 694 of 2,216 exception
  rows in 24 hours were cancellations.
- **Exception detail.** `Exception` is populated on every exception row (0 of
  10,298 were empty over 14 days). `Tables` is empty on about half of the
  exception rows (1,114 of 2,216). Check `Tables` before displaying it.
- **Quantiles cover finished queries.** `DurationP50`, `DurationP95`,
  `DurationP99` and `PeakMemoryP95` read rows with `IsFinished`. `ReadRowsP95`
  reads every row.
- **Totals cover every row**, including failed and cancelled queries:
  `DurationTotal`, `CpuTimeTotal`, `ReadRowsTotal`, `ReadBytesTotal`,
  `WrittenRowsTotal`, `WrittenBytesTotal`. `DurationTotal` and `CpuTimeTotal`
  are milliseconds.
- **CPU.** `CpuMs` is `ProfileEvents['OSCPUVirtualTimeMicroseconds']` in
  milliseconds. `CpuWaitMs` is the time the query's threads were runnable and
  waiting for a core. CPU and wait counters sum work across threads and can exceed
  `DurationMs`; their difference from wall time is not a latency decomposition.
- **Tables touched.** ClickHouse records the `Databases` and `Tables` arrays per
  query. `TableList` joins the table names into one string. `Tables` includes
  materialized-view targets. The `queries` table has no `Database` or `Table`
  scalar.
- **Columns and projections read.** `Columns` contains the query log's
  `columns` entries in `database.table.column` form. `Projections` contains
  its `projections` entries in `database.table.projection` form. A Map key read
  appears in `Columns` as a subcolumn, such as
  ``default.otel_traces.`SpanAttributes.key_http.route` ``.
- **Async inserts are logged twice.** A client `INSERT` with async inserts
  enabled logs as kind `Insert` when the data is queued. The write to disk logs
  later as kind `AsyncInsertFlush`. Both rows report written rows
  (5,562,323 on `inserts` and 5,662,840 on `insert_flushes` in one hour).
  `WrittenRowsTotal` on `queries` includes both rows. Use `inserts` for client
  inserts and `part_events` for physical writes. Flush rows carry
  the inserting user on 26.8 (0 of 16,456 had an empty `user`).

Dimensions: `Host`, `QueryId`, `QueryKind`, `User`, `CurrentDatabase`,
`Databases`, `Tables`, `TableList`, `QueryHash` (`normalized_query_hash` as a
string, which groups executions that differ only in literals), `QueryText`,
`Outcome`, `ServerRevision`, `Client` (the first token of `client_name`, or of
the HTTP user agent), `ExceptionCode`, `ExceptionName`, `Exception`,
`LogComment`.

Predicates: `IsInitialQuery`, `IsFinished`, `IsException`, `IsCancelled`,
`IsFailed`, `IsSelect`, `IsInsert`, `IsInsertFlush`.

Row values: `DurationMs`, `CpuMs`, `CpuWaitMs`, `PeakMemoryBytes`, `ReadRows`,
`ReadBytes`, `WrittenRows`, `WrittenBytes`, `ResultRows`, `ResultBytes`.

Aggregates: `QueryCount`, `SelectCount`, `InsertCount`, `InsertFlushCount`,
`FailedQueryCount`, `CancelledQueryCount`, `FailedBeforeStartCount`,
`FailedWhileProcessingCount`, `FailureRate`, `UserCount`, `QueryShapeCount`,
`DurationP50`, `DurationP95`, `DurationP99`, `DurationTotal`, `CpuTimeTotal`,
`ReadRowsTotal`, `ReadBytesTotal`, `WrittenRowsTotal`, `WrittenBytesTotal`,
`WrittenRowsAvg`, `ReadRowsP95`, `PeakMemoryP95`, `PeakMemoryMax`.

Example: p95 SELECT latency per user over time.

```json
{
  "@expr/timeseries_query": {
    "from": "selects",
    "select": ["DurationP95", "User"],
    "group_by": "User"
  }
}
```

## Running queries (`running_queries`)

`running_queries` reads the initial queries in `system.processes` on every
replica at query time (see [Per-host state](#per-host-state)). The queries that
a distributed query starts on other replicas are left out. The results include
the query that reads the table.

Scalars: `Host`, `User`, `QueryId`, `QueryKind`, `CurrentDatabase`, `QueryHash`,
`QueryText`, `ElapsedSec`, `MemoryBytes`, `PeakMemoryBytes`, `ReadRows`,
`ReadBytes`, `TotalRowsApprox`, `ScanProgress` (rows read over the server's
estimate, clamped to 0–1), `ScanProgressLabel`. Aggregates:
`RunningQueryCount`, `LongestRunningSec`, `RunningMemoryBytes`.

`QueryHash` is `normalizedQueryHash(query)`. It matched
`query_log.normalized_query_hash` on all 59,115 sampled rows. A running query
links to its `queries/{QueryHash}` page by this value.

```json
{
  "@expr/unbound_query": {
    "from": "running_queries",
    "select": ["RunningQueryCount", "LongestRunningSec", "RunningMemoryBytes"]
  }
}
```

## Materialized view executions (`view_executions`)

`view_executions` reads `system.query_views_log` without its `QueryStart`
rows: one row per view that an insert ran. `QueryId` is the `initial_query_id`
of the insert: the flush for an async insert, the insert itself for a sync
insert. `IsFailed` matches both exception statuses and excludes cancellations
(code 394).

- **Placeholder rows are excluded.** An async insert sent over the native
  protocol also logs one row per view under the client insert. Those rows have
  empty `ProfileEvents`, zero duration, zero read and written rows, and zero
  peak memory. The table drops rows matching all five conditions, so each
  execution counts once. On the verified server, 6,248 rows for one view in
  one hour held 2,567 such rows.
  With `log_profile_events = 0`, ClickHouse can log executions with empty
  `ProfileEvents`. The table retains those executions when duration, read
  rows, written rows, or peak memory is nonzero.
- **ClickHouse's own log flushes run views too.** A view on a system log, such
  as one that copies `system.opentelemetry_span_log` into a trace table, runs
  with an empty `QueryId`.

Scalars: `Host`, `ViewName`, `ViewDatabase` (the database part of
`ViewName`), `ViewTarget`, `ViewType`, `QueryId`, `ViewDurationMs`,
`ReadRows`, `WrittenRows`, `WrittenBytes`, `PeakMemoryBytes`, `ExceptionCode`,
`Exception`, `IsFailed`. Aggregates: `ViewExecutionCount`,
`FailedViewExecutionCount`, `ViewDurationTotal`, `ViewDurationAvg`,
`ViewDurationP95`, `WrittenRowsTotal`, `WrittenBytesTotal`.

## Async inserts (`async_inserts`)

`async_inserts` reads `system.asynchronous_insert_log`: one row per client
async insert. `QueryId` is the client query in `inserts`, and `FlushQueryId`
is the flush in `insert_flushes` (5,588 of 5,588 sampled rows matched both).
`FlushCount` counts distinct flushes, and `InsertsPerFlush` is the number of
client inserts each flush wrote. `FlushDelayMs` is the time from the insert to
its flush. `IsFailed` is any status other than `Ok`.

Scalars: `Host`, `Database`, `Table`, `Format`, `Status`, `QueryId`,
`FlushQueryId`, `InsertRows`, `InsertBytes`, `Exception`, `IsFailed`,
`FlushDelayMs`. Aggregates: `AsyncInsertCount`, `FailedAsyncInsertCount`,
`InsertRowsTotal`, `InsertBytesTotal`, `FlushCount`, `InsertsPerFlush`,
`FlushDelayP95`.

## Query traces (`query_spans`)

`query_spans` reads `system.opentelemetry_span_log`: the server-side execution
spans of queries that arrived with a `traceparent` header. Noemata's own
queries send one. The root span carries `attribute['clickhouse.query_id']`
(`SpanQueryId`), which equals `queries.QueryId`, and its children share its
`trace_id`. The `queries/{QueryHash}` frame reads the query ID, then the trace
ID, then the spans of that trace to draw an execution waterfall per run.

The execution drawer on the query shape page and Errors tab reads the
`ProfileEvents` and `Settings` maps from the matching `queries` row. It shows
CPU user, CPU system, CPU wait (`OSCPUWaitMicroseconds`), I/O wait, disk read,
network send, thread count, selected parts, ranges and marks, mark cache
misses, non-default settings, and profile events. Execution times are summed
across threads and can exceed the query duration. One 21-second execution on
nine threads used 8.2 seconds of CPU user time and 30.9 seconds of CPU wait.
`OSIOWaitMicroseconds` reads 0 unless host delay accounting is enabled.

Scalars: `Host`, `TraceIdText`, `SpanIdText`, `ParentSpanIdText`,
`OperationName`, `StartMs`, `FinishMs`, `SpanDurationMs`, `SpanQueryId`.

The table stores time in `finish_time_us`, a microsecond-epoch `UInt64`, and
sorts on `(finish_date, finish_time_us)`. The alias binds the page window
through `toDateTime(intDiv(finish_time_us, 1000000))`, which prunes the scan.
A one-hour bound in that form reads 712,704 rows where the same bound through
`fromUnixTimestamp64Micro(finish_time_us)` reads 231.7 million (`EXPLAIN
ESTIMATE`).

## Runtime timing and statistics metrics

`queries` exposes these ProfileEvents as nullable millisecond row values.
A missing event reads NULL, because an absent key does not establish that a
phase ran in zero time. Each row value has a `Total` aggregate in milliseconds;
the six preparation/statistics values also have a `P95` over finished queries.
For example, select `QueryPlanOptimizeMs` per query, `QueryPlanOptimizeTotal`
for summed work, or `QueryPlanOptimizeP95` for the latency distribution.

| Scalar prefix            | ProfileEvent                         | Meaning                                              |
| ------------------------ | ------------------------------------ | ---------------------------------------------------- |
| `QueryParse`             | `QueryParseMicroseconds`             | SQL parsing                                          |
| `QueryAnalysis`          | `QueryAnalysisMicroseconds`          | Analysis, including any scalar subquery execution    |
| `QueryPlanBuild`         | `QueryPlanBuildMicroseconds`         | Plan construction                                    |
| `QueryPlanOptimize`      | `QueryPlanOptimizeMicroseconds`      | Plan optimization                                    |
| `QueryPipelineBuild`     | `QueryPipelineBuildMicroseconds`     | Pipeline construction                                |
| `LoadedStatistics`       | `LoadedStatisticsMicroseconds`       | Loading column statistics; nested within preparation |
| `UserCpu`                | `UserTimeMicroseconds`               | User CPU across query threads                        |
| `SystemCpu`              | `SystemTimeMicroseconds`             | Kernel CPU across query threads                      |
| `IOWait`                 | `OSIOWaitMicroseconds`               | OS I/O wait across query threads                     |
| `ConcurrencyControlWait` | `ConcurrencyControlWaitMicroseconds` | Waiting for CPU execution slots                      |
| `ConcurrentQueryWait`    | `ConcurrentQueryWaitMicroseconds`    | Waiting for admission under query concurrency limits |
| `NetworkReceiveElapsed`  | `NetworkReceiveElapsedMicroseconds`  | Server-side receive elapsed time                     |
| `NetworkSendElapsed`     | `NetworkSendElapsedMicroseconds`     | Server-side send elapsed time                        |

- Phase timers measure elapsed work, which can include nested operations.
  Do not add `LoadedStatisticsMs` to preparation totals or subtract summed
  phase/CPU/wait counters from `DurationMs` to infer execution or network time.
  Network counters do not include all client, proxy or serialization overhead.
- Use `IsInitialQuery` when counting client requests on distributed workloads.
  Filter by `QueryHash`, `QueryKind`, `Client` or `LogComment` for workload
  attribution. Query text and IDs remain query-log dimensions.
- `StatisticsCacheHitCount`, `StatisticsCacheMissCount`, and
  `LoadedStatisticsCount` are per-query event counts, with corresponding
  `Total` aggregates. Missing count keys read zero recorded events.
- `server_metrics` provides `<prefix>Seconds` and `<prefix>SecondsRate` for
  every row in the table above. They read metric-log deltas; rates report
  seconds of accumulated work per second, not a percentage of query latency.
  ClickHouse 26.7 added the parse, analysis, plan-build and pipeline-build
  events. On servers without those columns, the corresponding `Seconds`
  readings are NULL and their `SecondsRate` readings are zero.
  Existing `ProcessCpuSeconds`/`ProcessCpuCores` and
  `CpuWaitSeconds`/`CpuWaitCores` retain their names.
- `ServerStatisticsCacheHitCount`, `ServerStatisticsCacheMissCount` and
  `ServerLoadedStatisticsCount` sum server-wide events.
  `StatisticsCacheHitRatio` divides hits by hits plus misses and is NULL
  when the counts sum to zero. `StatisticsCacheBytes` and
  `StatisticsCacheCells` read the latest sample per host. ClickHouse 26.10
  added these statistics-cache metrics. On older servers, the cache counts
  and hit ratio are NULL, while `StatisticsCacheBytes` and
  `StatisticsCacheCells` read zero.

## Scraped metrics (`prometheus_counters`, `prometheus_gauges`)

- Both aliases read the OTLP tables produced by the Prometheus receiver.
  They require `otel_metrics_sum` and `otel_metrics_gauge` in the connection's
  database. The system aliases remain usable without those tables.
- `views/prometheus/tables.resources.json` declares both tables with
  `managed: false` and the columns the aliases read: the series identity,
  `TimeUnix` and `Value`, and `AggregationTemporality` and `IsMonotonic` of
  `otel_metrics_sum`. The aliases read only those columns. The `@opentelemetry`
  pack holds the entries that create the tables; `noemata validate` reports a
  column whose type differs from that pack's entry. Both entries take
  `enabled` from the `@opentelemetry` pack's template, so they are disabled
  when `collect.schema` names `collector`.
- `prometheus_counters` selects monotonic cumulative sums
  (`AggregationTemporality = 2`). It exposes `Prometheus<prefix>Seconds` and
  `Prometheus<prefix>SecondsRate` for the timing table above, plus
  `PrometheusProcessCpuSeconds`, `PrometheusProcessCpuSecondsRate`,
  `PrometheusCpuWaitSeconds` and `PrometheusCpuWaitSecondsRate`.
  Values arrive in microseconds and are converted to seconds exactly once.
- Cache counters are `PrometheusStatisticsCacheHitCount`,
  `PrometheusStatisticsCacheMissCount`, `PrometheusLoadedStatisticsCount` and
  `PrometheusStatisticsCacheHitRatio`. `prometheus_gauges` provides
  `PrometheusStatisticsCacheBytes` and `PrometheusStatisticsCacheCells` as the
  latest sample per series, summed across targets.
- Series identity includes `ServiceName`, `ResourceAttributes`, `MetricName`
  and `Attributes`, preserving target, cluster and label distinctions. Keep
  resource enrichment stable over a server's lifetime. No key narrowing has
  been verified across external collector configurations.
- Counters declare `nullable: false`: `otel_metrics_sum.Value` is non-nullable
  `Float64`, and division by a nonzero constant preserves non-nullability.
  They leave `monotonic` undeclared because a ClickHouse restart resets values
  under the same series identity without an accumulation epoch. The OTel
  `IsMonotonic` flag does not establish that guarantee.
- The verified receiver leaves `StartTimeUnix` at zero. These counters use
  observed positive steps without an accumulation epoch. The first sample
  and the drop across a reset contribute zero; work before the first sample
  or between a restart and its first scrape cannot be recovered.
- Use buckets of at least one minute for the default 30-second scrape
  interval. A rate needs at least two samples per series.
- Keep one scraper per target. Do not add Prometheus readings to metric-log
  or query-log readings: the sources overlap. Counter totals need not agree
  at window edges because metric-log and scrape intervals differ.

## Server metrics (`server_metrics`)

`server_metrics` is a timeseries table over `system.metric_log`, which holds
one row per second with one column per metric (2,109 columns on 26.8.10).
The source explicitly selects `hostname`, `event_time`, and
`COLUMNS('^(ProfileEvent_|CurrentMetric_)')`. Keep this projection: ClickHouse's
`SELECT *` omits bucketed metric aliases. The compiler narrows the source for
queries with resolved dependencies, binding ownership, and compatible selectors.
Narrowing retains `COLUMNS()` with an exact-name regex, preserving ClickHouse's
column enumeration. Unresolved scopes, including joins, qualified references,
ambiguous binding names, and sorting a renamed measure in `ORDER BY`, retain
the authored source and its alias exposure. Those queries
still incur the analysis cost of expanding the selected aliases.
The series identity is `hostname`. One server had 0 duplicate
`(hostname, event_time)` samples over 24 hours.

Every scalar except `Host` is a measure or a ratio of measures. Select measures directly, in a plain
query for the window or in a timeseries query for each bucket. Do not wrap a
measure in another aggregate such as `sum()` or `avg()`.

- **Counters** read non-nullable `UInt64` `ProfileEvent_*` columns, which hold
  per-interval deltas (`temporality: "delta"`, `nullable: false`). Constant
  unit conversions preserve non-nullability. A counter returns the total for the window or
  bucket: `ExecutedQueryCount`, `ExecutedSelectCount`, `ExecutedInsertCount`,
  `QueryExceptionCount`, `InsertedRows`, `InsertedBytes`, `SelectedRows`,
  `SelectedBytes`, `DiskReadBytes`, `DiskWriteBytes`, `DelayedInsertCount`,
  `RejectedInsertCount`, `DelayedInsertMs`, `AsyncInsertQueryCount`,
  `AsyncInsertRows`, `AsyncInsertBytes`, `KeeperHardwareExceptionCount`,
  `KeeperUserExceptionCount`, `ProcessCpuSeconds`, `CpuWaitSeconds`,
  `MarkCacheHitCount`, `MarkCacheMissCount`, `UncompressedCacheHitCount`,
  `UncompressedCacheMissCount`, `FilesystemCacheReadBytes`,
  `FilesystemCacheSourceReadBytes`, `FilesystemReadBytes` (`OSReadChars`, which
  includes reads the OS page cache served), `KeeperTransactionCount`,
  `KeeperWaitSeconds`.
- **Rates** divide a counter's increase by the observed elapsed time. This
  calculation accounts for any `collect_interval_milliseconds`: `QueryRate`,
  `InsertedRowsRate`,
  `InsertedBytesRate`, `SelectedRowsRate`, `SelectedBytesRate`,
  `DiskReadBytesRate`, `DiskWriteBytesRate`, `ProcessCpuCores`, `CpuWaitCores`,
  `KeeperTransactionRate`, `KeeperWaitRate` (seconds waited on Keeper per second).

- **Levels** read `CurrentMetric_*` columns. Except for the latest-sample
  statistics-cache levels described above, the plain name is the average
  over the window and the `Max` or `Min` name is the extreme: `ActiveQueries`,
  `ActiveQueriesMax`, `MemoryTracked`, `MemoryTrackedMax`, `MergeMemoryTracked`
  (the share of tracked memory used by merges and mutations), `ActiveMerges`,
  `ActiveMergesMax`, `ActiveMutations`, `MergePoolTasks`, `TcpConnections`,
  `HttpConnections`, `ConnectionsMax` (the peak of TCP, HTTP, MySQL and
  PostgreSQL connections together), `PendingAsyncInserts`, `PendingAsyncInsertsMax`,
  `DelayedInsertsNow`, `KeeperSessions`, `KeeperSessionsMin`, `KeeperWatches`,
  `KeeperRequests`, `ReplicatedFetches`, `ReplicatedSends`, `ActiveThreadsMax`,
  `AttachedTablesMax`, `AttachedDatabasesMax`, `ActivePartsMax`.
- **Hit rates** are ratios of two counters: `MarkCacheHitRate`,
  `UncompressedCacheHitRate`, `FilesystemCacheHitRate`. `PageCacheHitRate` is
  `(FilesystemReadBytes - DiskReadBytes) / FilesystemReadBytes`: the share of
  filesystem reads that needed no disk read.

Readings that differ from the `queries` table:

- `ExecutedQueryCount` (ProfileEvent `Query`) does not count async insert
  flushes and reads lower than `queries.QueryCount`: 39,546 against 59,240 in
  one hour, 16,382 of which were flushes.
- `QueryExceptionCount` (ProfileEvent `FailedQuery`) includes cancellations.
  It read 82 in an hour in which `queries` held 82 exception rows.
- `InsertedRows` counts rows written into every table, including
  materialized-view targets and the server's own `system` log tables. It read
  9.2 million in an hour in which clients inserted 5.6 million rows, and it
  matched the rows of new parts in `system.part_log` across all databases.

## Host metrics (`host_metrics`, `current_metrics`)

`host_metrics` is a timeseries table over `system.asynchronous_metric_log`,
which holds one row per metric per sample. The series identity is
`(hostname, metric)`. `MetricName` and `MetricValue` expose the raw rows.

Each named measure filters on one `metric`. The compiler adds that filter to
the scan. The table is sorted metric-first. A query that selects named measures
reads only their rows; one measure read 25,347 of the 1.1 million rows in one
hour.

| Measure                                                        | Metric                                                                     | Reading                                    |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------ |
| `HostCpuUserShare`, `HostCpuSystemShare`, `HostCpuIoWaitShare` | `OSUserTimeNormalized`, `OSSystemTimeNormalized`, `OSIOWaitTimeNormalized` | average share of all cores, 0–1            |
| `HostCpuUserCores`, `HostCpuSystemCores`                       | `OSUserTime`, `OSSystemTime`                                               | average cores in use                       |
| `MemoryResident`, `MemoryResidentMax`                          | `MemoryResident`                                                           | average and peak of the server process     |
| `MemoryAllocated`                                              | `jemalloc.allocated`                                                       | average bytes the allocator has handed out |
| `PrimaryKeyMemory`                                             | `TotalPrimaryKeyBytesInMemoryAllocated`                                    | average bytes held by primary keys         |
| `HostMemoryAvailableMin`                                       | `OSMemoryAvailable`                                                        | lowest sample                              |
| `HostMemoryTotal`                                              | `OSMemoryTotal`                                                            | latest sample                              |
| `CGroupMemoryUsed`, `CGroupMemoryLimit`                        | `CGroupMemoryUsed`, `CGroupMemoryTotal`                                    | average, and latest sample                 |
| `LoadAverage1`                                                 | `LoadAverage1`                                                             | average                                    |
| `FsAvailableBytes`, `FsTotalBytes`                             | `FilesystemMainPathAvailableBytes`, `FilesystemMainPathTotalBytes`         | latest sample of the main data path        |
| `FsFreeRatio`                                                  |                                                                            | `FsAvailableBytes / FsTotalBytes`          |
| `MaxPartsPerPartition`                                         | `MaxPartCountForPartition`                                                 | highest sample                             |
| `UptimeSec`                                                    | `Uptime`                                                                   | latest sample                              |

From 26.8 `system.asynchronous_metric_log` has a `key` column, and the
per-core and per-device metrics log one row per key. Every metric in the table
above has an empty `key` on 26.8.10. A measure over a keyed metric would merge
the keys into one series, because `key` is not part of the identity. The pack
supports servers whose table has no `key` column.

`current_metrics` reads `system.asynchronous_metrics` on every replica, the
latest value of each metric per replica: `Host`, `MetricName`, `MetricValue`,
`MetricDescription`. Group by `Host` or filter on it before reading a value.

Example: host CPU chart.

```json
{
  "@expr/timeseries_query": {
    "from": "host_metrics",
    "select": ["HostCpuUserShare", "HostCpuSystemShare", "HostCpuIoWaitShare"]
  }
}
```

### Three CPU readings

All three are in cores and answer different questions. Measured over the same
hour on one server:

| Reading            | Scalars                                                | Source                         | Cores |
| ------------------ | ------------------------------------------------------ | ------------------------------ | ----: |
| Host               | `host_metrics.HostCpuUserCores` + `HostCpuSystemCores` | OS counters, all processes     |  1.45 |
| ClickHouse process | `server_metrics.ProcessCpuCores`                       | the server process's CPU time  |  1.10 |
| Queries            | `queries.CpuTimeTotal` divided by the window length    | CPU time attributed to queries |  0.58 |

The process reading includes merges and other background work, which
`queries` does not record.

## Errors (`error_events`, `error_totals`, `warnings`, `crash_events`)

- `crash_events` reads `system.crash_log`, one row per fatal signal: `Host`,
  `Signal`, `SignalDescription`, `CrashQueryId`, `ServerVersion`, and the
  aggregate `CrashCount`. One server had the table with no rows.

- `error_events` reads `system.error_log`, a time series with one row per
  error code per collection interval in which the error fired. `value` is the
  number of occurrences in that interval (consecutive rows read 6, 6, 4, 4, 6,
  4, 10). `ErrorCount` (`sum(value)`) gives the count for the window. The log
  covers every error the server raises, including errors in merges and
  background jobs that never reach `queries`: it held 24,498 `TYPE_MISMATCH`
  errors in 24 hours in which `queries` held 2,216 exception rows. Scalars:
  `Host`, `ErrorName`, `ErrorCode`, `IsRemote`; aggregates `ErrorCount`,
  `ErrorNameCount`.
- `error_totals` reads `system.errors` rows with `value > 0` on every replica,
  one row per error and replica. `ErrorsSinceStart` is cumulative since that
  replica started and resets on its restart. Do not use it for a windowed
  reading. Scalars: `Host`, `ErrorName`, `ErrorCode`, `IsRemote`,
  `ErrorsSinceStart`, `LastErrorTime`, `LastErrorMessage`, `LastErrorQueryId`;
  aggregate `ErrorsSinceStartTotal`.
- `warnings` reads `system.warnings` on every replica: `Host`, `WarningMessage`,
  and `WarningCount`, the number of distinct messages.

`queries` exception rows, `error_events` and `error_totals` measure overlapping
but different things. One failed query can raise several errors in
`error_events`.

## Part events (`part_events`)

`part_events` reads `system.part_log`: one row per part event.

- `IsNewPart`, `IsMerge` and `IsMutatePart` require `error = 0`.
- A `NewPart` row with error 389 is a deduplicated insert
  (`IsDeduplicatedInsert`, `DeduplicatedInsertCount`). It writes no part. One
  server logged 6 in 24 hours.
- `HasError` and `PartErrorCount` exclude error 389.
- `IsMerge` matches `MergeParts` rows. ClickHouse also logs a `MergePartsStart`
  row per merge, which no scalar counts.
- `PartsEliminated` is the number of parts by which a merge reduced the active
  part count: `length(merged_from) - 1`, or `length(merged_from)` for a
  `TTLDropMerge`. A `TTLDropMerge` removes an expired part and writes an empty
  result part that never becomes active. ClickHouse logs a `RemovePart` row for
  the empty result after `old_parts_lifetime`.
  `PartsEliminatedByMerges` sums `PartsEliminated` over merges. On the live
  server, each of 300 `TTLDropMerge` rows on `otel_metrics_sum` in one day
  removed one active part.
- A `TTLDeleteMerge` deletes expired rows and writes a non-empty part, so it
  reduces the part count only when it merges more than one part.
- `NewPartCount - PartsEliminatedByMerges` is the net change in active parts
  over the window. A partition's active part count rises between merges. On
  one server, each table's one-hour net change stayed between -18 and +17
  across 13 days.
- `PartitionId` is the row's `partition_id`, used to join per-host part state.
- `NewPart` rows include the parts of materialized-view targets and of the
  server's own `system` log tables. `IsSystemTable` separates the latter.
- `MergeReason` is `RegularMerge`, `TTLDeleteMerge` or `TTLDropMerge` on merge
  rows and `NotAMerge` on other rows.
- `IsRemovePart` rows record the removal of inactive parts, which follows
  every merge. Every replica logs the removal, so `RemovedPartCount` counts a
  part once per replica: 5,131 rows for 1,758 parts on a three-replica
  ClickHouse Cloud service. `NewPart`, `MergeParts` and `MutatePart` rows are
  logged by one replica.
- `NewPartRowsAvg` is the mean rows per new part. A low value means inserts
  are too small.
- `MutationCount` counts distinct `mutation_ids` across `MutatePart` rows, so
  one mutation that rewrites many parts counts once. `MutatedPartCount` counts
  the rewritten parts. Both include `MATERIALIZE` operations and lightweight
  `DELETE` statements, which run as mutations. One server recorded at most
  8 mutations, which rewrote 1,497 parts, on one table in one day.

Scalars: `Host`, `Database`, `Table`, `Partition`, `PartName`, `EventType`,
`MergeReason`, `IsSystemTable`, `IsNewPart`, `IsDeduplicatedInsert`, `IsMerge`,
`IsMutatePart`, `IsRemovePart`, `IsMovePart`, `HasError`, `DurationMs`,
`SizeBytes`, `EventRows`, `ErrorCode`, `ErrorName`, `Exception`,
`PeakMemoryBytes`, `PartsEliminated`, `PartitionId`.

Aggregates: `NewPartCount`, `NewPartRowsTotal`, `NewPartBytesTotal`,
`NewPartRowsAvg`, `NewPartBytesAvg`, `NewPartDurationP95`,
`DeduplicatedInsertCount`, `MergeCount`, `MergedRowsTotal`, `MergedBytesTotal`,
`MergeDurationP95`, `MergeDurationTotal`, `MergePeakMemoryMax`,
`PartsEliminatedByMerges`, `MutatedPartCount`, `MutationCount`, `RemovedPartCount`,
`PartErrorCount`.

## Per-host state

The `*_by_host` inline views in `views/*/system_state.resources.json` read the
state tables that differ per replica: `system.parts`, `system.detached_parts`,
`system.tables`, `system.disks`, `system.merge_tree_settings`,
`system.server_settings`, `system.processes`, `system.merges`,
`system.asynchronous_metrics`, `system.errors`, `system.warnings` and
`system.replicas`. Each view's `from` uses the
`system_source` template, and its `select` adds `FQDN() AS host` on each server.
With `db.clickhouse.cluster` set, the views read every replica through
`clusterAllReplicas(_cluster_name, …)`. With `db.clickhouse.cluster: false`,
they read the connected server. `FQDN()` matches `part_events.Host`;
`hostName()` returns the short name, which doesn't match `hostname` on the live
server. `running_queries`, `running_merges`, `current_metrics`, `error_totals`,
`warnings`, `replicas`, `disks`, `detached_parts` and `host_server_settings`
expose the column as `Host`.
`mutations` reads `system.mutations` on the connected server, because a
replicated table lists the same mutations on every replica.

- `host_parts`: `Host`, `Database`, `Table`, `PartitionId` and `IsActive`, with
  one row per part on each host. Counts reflect the parts when the query runs.
- `host_tables`: `Host`, `Database`, `Table`, `Engine` and
  `TablePartsToDelayInsert`. The latter is the `parts_to_delay_insert` from the
  `SETTINGS` clause of `create_table_query`, or `NULL` when the table doesn't
  set it.
  Reading `create_table_query` took about 1 s on a server with 842
  tables.
- `host_merge_tree_settings`: `Host`, `SettingName`, `SettingValue`, the
  host's MergeTree settings.

`merge_backlog_growth` left-joins the state tables onto `part_events` by host,
table and partition. The limit is the table's `parts_to_delay_insert`, or the
host's MergeTree setting (1,000 by default) when the table doesn't set a value
or sets 0. A partition whose host no longer
reports MergeTree settings, such as a renamed host in retained `part_log` rows,
has no limit and produces no reading.

## Parts on disk (`parts`, `detached_parts`)

`parts` reads `system.parts`. Queries read only active parts; inactive parts
await cleanup. Every size and count aggregate except `InactivePartCount` reads
active parts only.

Scalars: `Database`, `Table`, `Partition`, `PartitionId`, `PartName`,
`DiskName`, `IsActive`, `IsSystemTable`, `PartRows`, `BytesOnDisk`,
`UncompressedBytes`, `CompressedBytes`, `PartLevel`, `PartType`,
`ModificationTime`. Aggregates: `BytesOnDiskTotal`, `PartRowsTotal`,
`ActivePartCount`, `InactivePartCount`, `CompressionRatio`, `PartBytesAvg`,
`PartRowsAvg`, `TableCount`, `PartitionCount`, `NewestPartTime`.

- `PartitionCount` counts distinct `(database, table, partition_id)` over
  active parts (621 on one server).
- `TableCount` counts tables that have at least one active part.
  `DefinedTableCount` on `tables` counts every table.
- ClickHouse throttles inserts per partition. `parts_to_delay_insert` and
  `parts_to_throw_insert` compare against the active parts of one partition.
  Group `ActivePartCount` by `Database`, `Table`, and `Partition`.
  `merge_tree_settings` holds the server's thresholds.

`detached_parts` reads `system.detached_parts` on every replica when
`db.clickhouse.cluster` is set, or on the connected server otherwise: `Host`,
`Database`, `Table`, `PartitionId`, `PartName`, `BytesOnDisk`,
`ModificationTime`, `DiskName`, `DetachReason`, `DetachedPartCount`. A count
that does not group by `Host` adds the detached parts of every replica.

## Merges and mutations in flight (`running_merges`, `mutations`)

`running_merges` reads `system.merges` on every replica: `Host`, `Database`, `Table`, `ResultPart`,
`Progress` (0–1), `ProgressLabel`, `ElapsedSec`, `NumParts`, `TotalSizeBytes`,
`RowsRead`, `RowsWritten`, `MemoryBytes`, `IsMutation`, `MergeAlgorithm`.
Aggregates: `RunningMergeCount` (rows that are not mutations),
`RunningMutationCount`, `MergeMemoryBytes`.

`mutations` reads `system.mutations`, which keeps finished mutations:
`Database`, `Table`, `MutationId`, `Command`, `CreateTime`, `IsDone`,
`IsKilled`, `PartsToDo`, `FailedPart`, `FailReason`, `FailTime`, `IsStuck` (a
part failed and the mutation is neither done nor killed), `MutationStatus` (`done`, `killed`,
`stuck` or `applying`). Aggregates: `PendingMutationCount`,
`StuckMutationCount`, `MutationPartsRemaining`.

## Catalog (`tables`, `columns`, `disks`, `settings`, `server_settings`, `merge_tree_settings`, `replicas`)

- `tables` reads `system.tables` without temporary tables: `Database`, `Table`,
  `Engine`, `HasTtl` (`engine_full` contains a `TTL` clause), `PartitionKey`,
  `SortingKey`, `PrimaryKey`, `TableComment`, `TableRows`, `TableBytes`,
  `IsSystemTable`, `DefinedTableCount`, `DependentViewCount` (the length of
  `dependencies_table`, the materialized views that read from the table).
- `columns` reads `system.columns`: `Database`, `Table`, `IsSystemTable`, `ColumnName`,
  `ColumnType`, `ColumnCompressedBytes`, `ColumnUncompressedBytes`, and the
  aggregate `ColumnsHash`. `ColumnsHash` hashes the sorted `(name, type)`
  tuples in each group. Grouping by `Database` and `Table` identifies a table's
  schema regardless of column order.
- `disks` reads `system.disks` on every replica when
  `db.clickhouse.cluster` is set, or on the connected server otherwise. It
  returns one row per disk and server: `Host`, `DiskName`, `DiskType`,
  `FreeBytes`, `UnreservedBytes`, `TotalSpaceBytes`, `UsedBytes`, `FreeRatio`,
  `IsReadOnlyDisk`, `IsBrokenDisk`, `IsRemoteDisk`, and `DiskMinFreeRatio`, the
  lowest free share across the selected disks and servers.
- `settings` reads `system.settings` for the querying session: `SettingName`,
  `SettingValue`, `SettingDefault`, `SettingType`, `IsChanged`,
  `IsSettingReadonly`. The rows include the settings of the request that reads
  them, such as `log_comment` and `max_threads`. Each client reads the values
  from its own session.
- `server_settings` reads `system.server_settings`, the server configuration:
  `SettingName`, `SettingValue`, `SettingDefault`, `IsChanged`. The rows are
  the same for every client. `host_server_settings` reads the same table on
  every replica: `Host`, `SettingName`, `SettingValue`, `SettingDefault`,
  `IsChanged`.
- `merge_tree_settings` reads `system.merge_tree_settings`: `SettingName`,
  `SettingValue`, `SettingDefault`, `IsChanged`, and the aggregates
  `PartsToDelayInsert` and `PartsToThrowInsert` (1000 and 3000 on the live
  server, the ClickHouse defaults).
- `replicas` reads `system.replicas` on every replica, one row per replicated
  table and replica: `Host`, `Database`, `Table`, `ReplicaName`, `IsLeader`, `IsReadonly`,
  `IsSessionExpired`, `FutureParts`, `PartsToCheck`, `QueueSize`,
  `InsertsInQueue`, `MergesInQueue`, `AbsoluteDelaySec`, `TotalReplicas`,
  `ActiveReplicas`, `LostPartCount`. Aggregates: `ReplicatedTableCount` (distinct
  `Database` and `Table` pairs), `ReadonlyReplicaCount`, `ExpiredSessionCount`, `MaxDelaySec`,
  `QueuedOperations`. The table is empty on a server without replicated
  tables, and the counts then read 0.

## Cross-table joins

- `QueryId` joins `queries`, `running_queries`, `view_executions` (the flush
  or sync insert in `insert_executions` that ran the view), `async_inserts`
  (the client insert), `query_spans`
  through `SpanQueryId`, and `error_totals` through `LastErrorQueryId` (the
  last query that raised the error).
- `async_inserts.FlushQueryId` equals the `QueryId` of the flush in
  `insert_flushes`.
- `QueryHash` groups the executions of one normalized query on `queries` and
  `running_queries`. It is the route param of `queries/{QueryHash}`.
- `Database` and `Table` are shared by `parts`, `part_events`,
  `running_merges`, `mutations`, `detached_parts`, `tables`, `columns`,
  `replicas` and `async_inserts`. They are the route params of
  `tables/{Database}/{Table}`, which scope every table that declares them.

## Breakdown dimensions

`QueryKind` (Select, Insert, AsyncInsertFlush, …) · `User` · `CurrentDatabase`
· `Client` · `QueryHash` · `ExceptionName` · `ErrorName` · `EventType` and
`MergeReason` (part events) · `Partition` · `DiskName` · `Engine` · `ViewName`.

## Dashboards in this pack

Query detail tables expose `QueryText` and `event_time`. Insert latency charts read `DurationP50`, `DurationP95` and `DurationP99` from `inserts`; the scalar titles and formats provide their display labels and units.

| Route                                   | What it answers                                                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@clickhouse`                           | Alerts, changes, open recommendations, workload, latency, ingest, errors, and running query counts                                                                                         |
| `@clickhouse/queries`                   | Workload breakdowns, query shapes ordered by total time, p95, calls, failures, bytes read, memory, or CPU, and running queries                                                             |
| `@clickhouse/ingestion`                 | Insert throughput, latency, batching quality, async inserts, throttling, insert time in materialized views                                                                                 |
| `@clickhouse/storage`                   | What's on disk, largest tables, parts per partition, disks                                                                                                                                 |
| `@clickhouse/merges`                    | Merge throughput, reasons, duration and backlog, running merges, pending mutations                                                                                                         |
| `@clickhouse/server`                    | CPU, memory, disk I/O, connections, concurrent queries, cache hit rates, Keeper, server warnings; the replica tiles and table render when `replicas` has rows                              |
| `@clickhouse/errors`                    | Failed queries, server error log, cumulative error counters                                                                                                                                |
| `@clickhouse/queries/{QueryHash}`       | One query shape. Sections: `overview` (alerts and changes, latency and calls, SQL, tables it touches) and `executions` (runs with their execution waterfall)                               |
| `@clickhouse/tables/{Database}/{Table}` | One table. Sections: `overview` (alerts and changes, writes, merges, part churn), `queries` (query shapes that touch the table) and `structure` (partitions, column footprints, mutations) |

The page header's `Host` filter applies in every section to each view table
that defines a `Host` scalar. On the overview, **Disk free** shows the lowest
per-host `FsFreeRatio`. Its caption names that host and gives the host count
when multiple hosts report. **Peak memory tracked** shows the highest
`MemoryTracking` reading across hosts. Other overview tiles combine rows from
every replica.

The overview reads detections owned by or observed on `@clickhouse` or
`@opentelemetry/services/clickhouse`, including their child frames. Both the
`@clickhouse` overview and `@clickhouse/+/detections` set `frames` to those two
IDs for their detections and alert-reading tables. Rules use the `clickhouse`
service name reported by the live deployment. The detections page lists
workflows defined under `@clickhouse`. If another deployment uses a different
`service.name`, update both frame overrides and each rule's `observed_route`.
The overview shows the **Alerts and changes** rail through
`@core/detections.templates.json#/block/frame_rail`. Its badge counts the
alerts that fired inside the range and the alerts still firing. The
"Recommendations" list reads the selected range plus seven days on either
side and shows one row per rule, with the latest recommendation title and
body. The rail and the list are empty when deployment scheduling is off.
The table and query pages bind their own rows to
`@core/detections.templates.json#/block/detections_rail`. Each page sets
`entity_frame`, which makes the rail title link to that frame's
`+/detections/alerts` section. Markers link to detection instance pages.
Selecting a caption opens a drawer with
workflow facts, the rule's guide, and an **Instances** rail with one row per
instance in the selected range. Modified clicks on captions and other rows
open the rule page.

The `entity_detections` alias reads every record from `frame_detections`,
which binds the `frames` parameter of `all_frame_detections` to `[""]`;
automatic route scoping is disabled. The tables that `@core/views/detections`
exports opt out of route scoping themselves, because they have no `Database`,
`Table`, or `QueryHash` column.
Table pages filter records owned by `@clickhouse` on `noemata.detection.group.Database` and
`noemata.detection.group.Table`. Query pages filter on
`noemata.detection.group.QueryHash`. Table pages read query shapes through
`table_queries`, which filters `queries` with
`has(Tables, '<Database>.<Table>')` and sets `disable_auto_scope`.

### Insert time in materialized views (`@clickhouse/ingestion`)

The section at the bottom of the Ingestion tab answers where insert time goes.

- **Per insert.** `tabs/ingestion.templates.json#/expr/insert_view_rows` joins
  `insert_executions` with `view_executions` on `QueryId` and returns one row
  per insert that ran a view: `InsertQueryId`, `InsertTable`, `InsertMs`,
  `ViewMs` (the sum of its views' `view_duration_ms`), and `Views`. It is a
  tagged query, so each query that reads it compiles to one statement.
- **Inserted table.** `query_log` records no inserted table, and `Tables`
  also lists view targets and the tables an `INSERT … SELECT` reads. The
  inserted table is the set of tables the executed views read
  (`dependencies_table` in `system.tables`) minus the targets those views
  wrote. A table that is itself a view target, such as `otel_traces` written
  by a `system.opentelemetry_span_log` view, still resolves, and so does a
  timed-out insert whose later views never ran. The catalog is read now, so
  an insert whose views were all dropped since has an empty table.
- **Stats.** Insert time in views is the sum of view time over the sum of
  insert time. Views per insert and view time per insert average over the
  inserts that ran a view. Timed-out inserts counts client inserts that failed
  with `TIMEOUT_EXCEEDED`.
- **Tables.** "Which tables spend insert time in views?" groups the per-insert
  rows by `InsertTable`. "Which views take the most insert time?" groups
  `view_executions` by view, with the view's database and the table it reads.
  Executions from system log flushes are included there; they have no row in
  `insert_executions`, so the per-table table leaves them out.
- On the verified server over four hours, 10,364 inserts into
  `default.otel_traces` ran 11.4 views each, and views took 81% of their
  insert time.

## Detection rules (`detectors.workflows.json`)

Identity detectors batch initialization using the inherited frame timerange.
Current inventories (`new_table`, `table_dropped`, `schema_changed`,
`replica_count_changed`, `settings_changed`, and `server_warnings`) explicitly use
`initialization: { "batch": false }`; querying historical slices cannot
reconstruct past inventory.

The replay stored complete daily schedules in `noemata_wt_noemata20` on
September 7. Durations are exact p95s from persisted run records; all runs
completed successfully. `detached_parts` and `long_running_query` read current
system snapshots. `wide_reads` combines historical queries with current table
sizes. These measurements do not reconstruct historical system state.

| Rule                   | Runs |    p95 | Replay                                 |
| ---------------------- | ---: | -----: | -------------------------------------- |
| `merge_backlog_growth` |  288 | 6140ms | `2cba2141-67fd-41dc-b51a-0ac1e68f2a49` |
| `detached_parts`       |   96 | 4645ms | `2a6285b6-97af-4ab5-9c61-2ca2b0fc696c` |
| `long_running_query`   |  288 | 4975ms | `b5ef428b-034e-4c5e-ae6e-3c6ffb784136` |
| `wide_reads`           |    1 | 2871ms | `d49a5bf8-0474-448d-9dbd-2e1a4bb0767c` |

Configured limits cap how many alerts or recommendations each run admits. All
groups remain available for recovery evaluation. The per-user `slow_selects`
and `long_running_query` rules admit at most 20 users each.

The burn-rate rules group by `Host` and read seven days of `system.query_log`.
`SelectAvailability` excludes cancelled SELECTs, and `QueryAvailability` counts
successful queries. `QueryAvailability` is declared on `queries`; the SELECT
SLIs and their counters are declared on `selects`. The availability templates
read `system.query_log`.

The pack declares no SELECT latency SLI because the threshold depends on the
workload and view scalars cannot use SQL placeholders. To add one, declare a
good counter and an SLI over `FinishedQueryCount` on `selects` with a literal
threshold in `@clickhouse/views/queries.frame.overrides.json`. For example,
`"where": "IsFinished AND NOT (DurationMs > 1000)"` uses a 1,000 ms threshold.
Then add a `burn_rate` rule that reads the SLI in
`@clickhouse/detectors.workflows.overrides.json`. The
[`@noemata` pack README](../../noemata/frames/README.md#sli-measures) gives a
page-load example using both overlays.
Set the log TTL to at least seven days. `unread_tables` checks table names in
`system.query_log.tables`; ClickHouse records a view's source tables for a SELECT
through that view. A table written only by a materialized view is reported when
no SELECT reads it.

`detectors.workflows.json` defines each rule. A rule with parameters uses a
template in `workflows.templates.json`; every other rule holds its `execute`
inline. The `Default` column gives each
workflow's installation state and output. Rules marked † need a
deployment-specific threshold and ship disabled. Rules marked ‡ read
`system.query_views_log`, `system.asynchronous_insert_log`, or
`system.crash_log`. A server that Noemata did not provision may lack these
logs. A workflow run fails when its required log table is missing, so the
related rules ship disabled. A `detectors.workflows.local.json` overlay can change
`enabled`, `schedule`, or template parameters.

Every rule sets `observed_route` to
`@opentelemetry/services/clickhouse`, so its records appear on that service
page. Records store this page ID in `noemata.frame_id`. Table
rules group by `Database` and `Table`; query rules group by `QueryHash`. The
table and query pages filter on those group values.

`server_version_skew` compares revisions across servers. The current
single-server scope cannot detect skew.

`tiny_inserts` counts `NewPart` events in `part_events`, so it measures the
parts written by both synchronous and asynchronous inserts. The threshold of
two new parts per second allows for ClickHouse's guidance of about one insert
per second per table, plus a part in each materialized-view target. A materialized-view target is reported as its own table,
because each insert into the source table writes one part into each target.
The fix for a target is on the source table's inserts: batch rows on the
client, enable `async_insert`, or, when async inserts are already enabled,
raise `async_insert_busy_timeout_ms` or `async_insert_max_data_size`.
`merge_backlog_growth` reports tables whose part count grows on a host. The
rule groups by `Host` and compares each host's growth with that host's active
parts and `parts_to_delay_insert`. On upgrade from workflow version 1, the
first run starts new alert histories for each host and partition. `tiny_inserts`
can fire while merges keep up, because merging small parts still costs CPU and
disk writes.

`guides.templates.json` holds the `{ use }` guides for `merge_backlog_growth`
and `schema_changed`. For a `merge_backlog_growth` instance, the guide names the
partition and shows the table's part count, busiest partition, and net change
alongside the firing windows. It then explains possible causes: rows per new
part, the server merge pool and running merges, unfinished mutations, the
busiest partitions, and disk space. The instance page charts the rule's
estimate with its 24- and 6-hour levels. On the workflow page, the guide lists
the tables that gained parts in the last hour. For a `schema_changed` instance,
the guide lists the `ALTER`, `CREATE`,
`DROP`, and `RENAME` statements on the table from `system.query_log` and its
columns now. Statements on `__nm_` columns and projections come from Noemata's
resources files.

The other 51 rules have Markdown guides that embed evidence cells between
**Levels** and **Next steps**. The rules observe the ClickHouse service page,
so each cell switches to the `@clickhouse` hub frame, to the table page's frame
for the table the instance names, or to the query shape page's frame, with the
firing windows and change records read in the service frame and passed down.
The `wide_reads` and `failing_query_shapes` guides bind `QueryHash` in
`extend` and link to the query shape page from their prose.
Many cells reuse the hub's tab templates: Disks, Largest tables, Hottest
partitions by part count, Throttling, Ingestion by table, the insert time in materialized views section, Merge pool backlog,
Running merges & mutations, Pending mutations, Cumulative error counters,
Recent failed queries, Replicas, Keeper health, Connections, Memory, Tracked
memory, Concurrent queries, Server warnings, Running right now, Query shapes,
and SELECT latency, and the `table_detail_frame` card. `guides.templates.json`
adds the evidence those tabs lack: `error_series`, `database_failures`,
`user_queries`, `user_select_latency`, `revisions_series`, `revisions_table`,
`uptime_series`, `main_path_free`, `changed_server_settings`, `setting_row`,
`crashes_table`, `view_failures_table`, `object_counts`, `thread_pool_series`,
`select_failure_rate`, `insert_failure_rate`, `shape_profile`,
`shape_failures_series`, `shape_read_series`, the table-frame templates
`table_part_churn`, `table_partitions`, `table_insert_sizes`,
`table_detached_parts`, `table_part_errors`, `table_async_insert_failures`,
and `table_mutation_series`, and `table_ddl_queries`, which lists the
`DROP`, `RENAME`, `ALTER`, or `OPTIMIZE` statements that name the table.
Templates that read the instance's error name, database, user, view, setting,
or query hash take it through `detection_group`. The **Next steps** paragraphs
link the hub tabs with `frame:` links.

`wide_reads` evaluates query shapes only when `TableList` names one table.
`frequent_mutations` counts distinct mutations from `MutatePart` events in
`part_events`, because `system.mutations` keeps only the latest
`finished_mutations_to_keep` finished mutations per table (100 by default).
The count includes `MATERIALIZE` operations and lightweight `DELETE`
statements. The recommendation's `estimated_impact` is the number of parts the
mutations rewrote.

| Rule                           | Default        | Kind           | Variant      | Behavior                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | -------------- | -------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parts_per_partition`          | on · fault     | fault          | threshold    | Active parts per table partition: warning above 700 (clears below 500) and critical above 900.                                                                                                                                                                                                                              |
| `disk_free`                    | on · fault     | fault          | threshold    | Free space per disk and server: warning below 15% (clears above 20%) and critical below 5%.                                                                                                                                                                                                                                 |
| `disk_filling_up`              | on · fault     | fault          | threshold    | Estimated time to fill a server's main disk, based on its free-space trend below 30% free; reports estimates under seven days.                                                                                                                                                                                              |
| `stuck_mutations`              | on · fault     | fault          | threshold    | Mutations the server marks as stuck on a failing part.                                                                                                                                                                                                                                                                      |
| `insert_pressure`              | on · fault     | fault          | threshold    | Delayed or rejected inserts persist for two consecutive runs.                                                                                                                                                                                                                                                               |
| `replica_readonly`             | on · fault     | fault          | threshold    | Replicated tables with a read-only replica.                                                                                                                                                                                                                                                                                 |
| `replication_lag`              | on · fault     | fault          | threshold    | Maximum replica delay per table above 300 seconds; clears below 60 seconds.                                                                                                                                                                                                                                                 |
| `merge_backlog`                | on · fault     | fault          | threshold    | More than 15 active merges for three consecutive runs.                                                                                                                                                                                                                                                                      |
| `merge_backlog_growth`         | on · fault     | fault          | threshold    | Estimated hours until a partition reaches `parts_to_delay_insert` at its net growth over six hours; warning below 24 hours and critical below 6.                                                                                                                                                                            |
| `detached_parts`               | on · fault     | fault          | threshold    | Detached parts on any replica, grouped by table.                                                                                                                                                                                                                                                                            |
| `long_running_query`           | on · fault     | fault          | threshold    | The longest running query per user exceeds 1,800 seconds.                                                                                                                                                                                                                                                                   |
| `query_error_rate`             | on · fault     | fault          | threshold    | Per-database query failure rate above 5% for two runs with at least 100 queries. The rate excludes client cancellations and clears below 2%.                                                                                                                                                                                |
| † `slow_selects`               | off · site     | fault          | threshold    | SELECT p95 per user above 2,000 ms for two runs with at least 50 SELECTs.                                                                                                                                                                                                                                                   |
| `memory_pressure`              | on · fault     | fault          | threshold    | Peak resident memory as a share of cgroup memory or host memory when no cgroup limit is set, above 85% (warning) or 95% (critical) for two runs. Clears below 80%.                                                                                                                                                          |
| `failed_part_operations`       | on · fault     | fault          | threshold    | Failed merges, mutations, part writes, and moves per table in the last five minutes. Deduplicated inserts are excluded.                                                                                                                                                                                                     |
| ‡ `view_failures`              | off · source   | fault          | threshold    | Failed materialized view executions per view in the last five minutes.                                                                                                                                                                                                                                                      |
| ‡ `async_insert_failures`      | off · source   | fault          | threshold    | Async inserts per table that failed to parse or flush in the last five minutes.                                                                                                                                                                                                                                             |
| `insert_timeouts`              | on · fault     | fault          | threshold    | More than two client inserts per user failed with `TIMEOUT_EXCEEDED` in five minutes.                                                                                                                                                                                                                                       |
| `server_not_reporting`         | on · fault     | fault          | disappears   | No new `metric_log` rows for a host during three consecutive five-minute runs. The alert resolves when rows return or after one day.                                                                                                                                                                                        |
| `connection_saturation`        | on · fault     | fault          | threshold    | Peak client connections above 80% of `max_connections` (warning) or 95% (critical). Clears below 70%.                                                                                                                                                                                                                       |
| `query_concurrency_saturation` | on · fault     | fault          | threshold    | Peak running queries above 80% of `max_concurrent_queries` (warning) or 95% (critical). Clears below 70%. A limit of 0 is unlimited.                                                                                                                                                                                        |
| `thread_pool_saturation`       | on · fault     | fault          | threshold    | Peak active threads above 80% of `max_thread_pool_size` (warning) or 95% (critical). Clears below 70%.                                                                                                                                                                                                                      |
| `pending_mutations`            | on · fault     | fault          | threshold    | Mutations unfinished 15 minutes after creation, excluding mutations stuck on a failing part.                                                                                                                                                                                                                                |
| ‡ `server_crashed`             | off · source   | fault          | threshold    | Fatal signals recorded in `system.crash_log` during the last five minutes.                                                                                                                                                                                                                                                  |
| `slo_select_success`           | on · fault     | fault          | burn_rate    | SELECT success per server against a 99.9% objective over seven days. Cancellations are excluded. Warning and critical burn rates are 6 and 14.4.                                                                                                                                                                            |
| `slo_insert_success`           | on · fault     | fault          | burn_rate    | Insert and async-insert flush success per server against a 99.9% objective over seven days. Warning and critical burn rates are 6 and 14.4.                                                                                                                                                                                 |
| `error_watchlist`              | on · fault     | fault          | threshold    | Engine-fault errors in the last five minutes, including memory limits, too many parts, read-only tables, lost Keeper connections (`NO_ZOOKEEPER`), disk-space, and corruption errors. `KEEPER_EXCEPTION` is excluded because KeeperMap compare-and-set conflicts from Noemata's scheduler raise it during normal operation. |
| `saturation_watchlist`         | on · fault     | fault          | threshold    | More than four occurrences in five minutes of `TOO_MANY_SIMULTANEOUS_QUERIES`, `CANNOT_SCHEDULE_TASK`, or `AUTHENTICATION_FAILED`.                                                                                                                                                                                          |
| `new_error_name`               | on · change    | change         | appears      | Error-log names absent from the previous 28 days, excluding network and cancellation errors.                                                                                                                                                                                                                                |
| `new_db_user`                  | on · change    | change         | appears      | Database users absent from the previous 30 days of query history.                                                                                                                                                                                                                                                           |
| `new_table`                    | on · change    | change         | appears      | Tables in non-system databases that are new within the 30-day history window.                                                                                                                                                                                                                                               |
| `table_dropped`                | on · change    | change         | disappears   | A non-system table is absent for three consecutive hourly runs. The alert resolves when the table returns or after one day.                                                                                                                                                                                                 |
| `schema_changed`               | on · change    | change         | value_change | A table column hash differs from the value recorded during the previous 30 days.                                                                                                                                                                                                                                            |
| `server_revision_changed`      | on · change    | change         | appears      | Server revisions first seen in query history during the previous 30 days.                                                                                                                                                                                                                                                   |
| `replica_count_changed`        | on · change    | change         | value_change | A table total replica count differs from the value recorded during the previous 30 days.                                                                                                                                                                                                                                    |
| `server_restarted`             | on · change    | change         | appears      | Server boot times derived from uptime, first seen during the previous 30 days.                                                                                                                                                                                                                                              |
| `settings_changed`             | on · change    | change         | value_change | A server's hash of changed server settings differs from the value recorded for it in the previous 30 days.                                                                                                                                                                                                                  |
| `ingest_rate_change`           | on · change    | change         | changes      | A downward step in server-wide ingested rows per second over a 24-hour window.                                                                                                                                                                                                                                              |
| `server_warnings`              | on · recommend | recommendation | appears      | Warnings from `system.warnings` not recorded during the previous seven days; each warning creates a recommendation.                                                                                                                                                                                                         |
| `system_log_size`              | on · recommend | recommendation | threshold    | Active system tables larger than 5 GiB.                                                                                                                                                                                                                                                                                     |
| `tables_without_ttl`           | on · recommend | recommendation | threshold    | Active size of MergeTree tables without a TTL above 10 GiB.                                                                                                                                                                                                                                                                 |
| `too_many_partitions`          | on · recommend | recommendation | threshold    | More than 1,000 active partitions per table.                                                                                                                                                                                                                                                                                |
| `tiny_inserts`                 | on · recommend | recommendation | threshold    | Per non-system table, more than two new parts per second over the last hour with fewer than 1,000 average rows per new part. Materialized-view targets are reported as their own tables.                                                                                                                                    |
| `wide_reads`                   | on · recommend | recommendation | threshold    | Single-table query shapes executed at least 100 times with p95 rows read above half the row count of the table.                                                                                                                                                                                                             |
| `unread_tables`                | on · recommend | recommendation | threshold    | Non-system MergeTree tables larger than 1 GiB with no finished SELECT in the previous seven days.                                                                                                                                                                                                                           |
| `failing_query_shapes`         | on · recommend | recommendation | threshold    | Query shapes with more than 20 failed executions in the previous day. Client cancellations are excluded.                                                                                                                                                                                                                    |
| `server_version_skew`          | on · recommend | recommendation | threshold    | A server revision trails the newest revision in the deployment for seven days.                                                                                                                                                                                                                                              |
| `object_count_limits`          | on · recommend | recommendation | threshold    | Attached database, table, and active-part counts above 80% of `max_database_num_to_warn`, `max_table_num_to_warn`, and `max_part_num_to_warn`, respectively.                                                                                                                                                                |
| `optimize_final_usage`         | on · recommend | recommendation | threshold    | More than three finished `OPTIMIZE … FINAL` statements per table in the previous day.                                                                                                                                                                                                                                       |
| `frequent_mutations`           | on · recommend | recommendation | threshold    | More than 20 mutations per table in the previous day, counted from `MutatePart` events in `system.part_log`, including `MATERIALIZE` and lightweight `DELETE` mutations.                                                                                                                                                    |
| `too_many_views_on_table`      | on · recommend | recommendation | threshold    | More than 50 materialized views read from one table.                                                                                                                                                                                                                                                                        |
| `experimental_settings`        | on · recommend | recommendation | threshold    | Changed settings whose names begin with `allow_experimental` and whose values are enabled.                                                                                                                                                                                                                                  |

## Measurement limits

- **Per-query IO wait needs kernel delay accounting.** `OSIOWaitMicroseconds` in `ProfileEvents` and `metric_log` stays 0 unless `kernel.task_delayacct` is 1 on the host; `system.warnings` reports when it is off. The Host CPU chart reads `OSIOWaitTimeNormalized` from `/proc/stat` and is not affected.
- **Network metrics are unavailable on the verified server.**
  `NetworkReceiveBytes` and `NetworkSendBytes` read `nan` there. The pack has
  no network chart.
- On the verified server, `thread_pool_saturation`, `object_count_limits`, `pending_mutations`, `frequent_mutations`, `too_many_views_on_table`, and `experimental_settings` returned no rows or values below their thresholds.
- On the verified server over 7 days, no table exceeded the `tiny_inserts` threshold. The highest hourly rates were 1.7 new parts per second on the `noemata_file_*` tables (1 to 2 rows per part) and 1.5 on `otel_traces` (250 to 500 rows per part), its materialized-view target `otel_traces_trace_id_ts` (about 20 rows per part), and the Noemata rollup tables (6 rows per part).

- `connection_saturation`, `query_concurrency_saturation`, `thread_pool_saturation` and `object_count_limits` join `host_server_settings` to the per-host peaks in `server_metrics` on `Host`, so each replica's peak is compared with its own limit. `object_count_limits` takes the largest ratio across hosts. `ConnectionsMax` sums connections across client protocols before comparing the result with `max_connections`.
- `server_not_reporting` cannot run when its monitored server is offline. The `@noemata` workflow failure rules cover that case.

- **Retention follows the server's TTLs.** `noemata compose up` sets 7 days on the nine
  logs it enables. One server kept `query_log`, `metric_log`, `part_log`
  and `query_views_log` for 14 days, `asynchronous_metric_log` and
  `opentelemetry_span_log` for 7 days, `error_log` for 90 days and
  `asynchronous_insert_log` for 3 days. A TTL drops whole parts; slightly
  older rows can remain. State tables have no retention; `error_totals` resets
  when the server restarts.
- **Self-observation is included.** The dashboards' own queries appear in
  `queries` and `running_queries`, and Noemata's file store runs on the same
  server.
- **Reading every replica needs `REMOTE`.** With `db.clickhouse.cluster` set,
  the history logs and per-host state tables call `clusterAllReplicas()`. An
  account with only `SELECT ON system.*` gets `ACCESS_DENIED` on those
  aliases. Grant `REMOTE ON *.*`, or set `db.clickhouse.cluster` to `false`.
  The other system aliases show only the connected server.
- **Connected-server tables read one replica per query.** `tables`, `columns`,
  `parts`, `mutations`, `settings`, `server_settings` and
  `merge_tree_settings` read the replica that receives the query. A load
  balancer, such as a ClickHouse Cloud endpoint, can send each query to
  another replica. `server_settings` and the `system` database rows of `parts`
  differ between replicas, so `system_log_size` evaluates one replica per run.
  On the Cloud service, five changed server settings differed between
  replicas, including `max_server_memory_usage`. `settings_changed` reads
  `host_server_settings` and tracks each replica. `disks` and
  `detached_parts` read every replica; the Cloud service returned 27 disk
  rows, nine per replica.
- **Host measures describe the node in a container.** On the Cloud service,
  `OSUserTimeNormalized` divided the Kubernetes node's CPU time by the
  container's CPU limit, and `HostCpuUserShare` read 123% on one replica.
  `HostMemoryTotal`, `HostMemoryAvailableMin`, `LoadAverage1`,
  `FsAvailableBytes` and `FsTotalBytes` also describe the node and its local
  disk. `ProcessCpuCores`, `MemoryResident` and `CGroupMemoryLimit` describe
  the server. `system.disks` reports object storage disks with 16 EiB of free
  and total space.
- **A Cloud service runs its own queries.** In one hour, the service's
  internal accounts ran 10,117 of the 23,777 queries in `queries`. Filter
  `User` to select the workload.
- **Execution waterfalls need traced queries.** Queries need a `traceparent`
  header to produce rows in `query_spans`. The span queries use the page time
  range; widen the range when an execution is near its edge.
- **The insert-throttle share uses the default threshold.** The Storage tab's
  `DelayShare` divides a partition's `ActivePartCount` by 1000, the default
  `parts_to_delay_insert`. The displayed share is inaccurate when the server
  overrides this setting. The part count remains accurate.
  `merge_tree_settings.PartsToDelayInsert` and `PartsToThrowInsert` expose the
  server's configured thresholds.
- **Sample query text dominates a per-shape scan.** `query_log` stores full
  query text. Over three hours, reading one `QueryText` sample per `QueryHash`
  scanned 386 MB. The same grouping without query text scanned 7.7 MB.
- **Insert totals vary by table.** In one hour, `inserts` and `async_inserts`
  each counted 5.6 million client rows. `insert_flushes` counted those rows
  again during the flush. `view_executions` counted 0.6 million rows written to
  materialized-view targets. `server_metrics.InsertedRows` and
  `part_events.NewPartRowsTotal` counted 9.2 million rows across all tables,
  including `system` logs.
- **Compiled but not verified against rows.** `detached_parts` was empty on
  both servers, so whether replicas with shared storage list the same detached
  part is unknown. `mutations` had no pending row. `replicas` had 147 rows on
  the Cloud service, one per `SharedMergeTree`-family table and replica, with no
  read-only replica and no delay.

## Weekly report

`reports.workflows.json` enables the weekly report every Monday at 07:00.
Use `reports.workflows.overrides.json` to override its schedule or enabled state.
The template emits `noemata.report` with `report.kind` into
`@opentelemetry/views/extractions`; it does not send notifications.

Weekly storage reports include tables with at least 1 GiB of active parts. Each
report includes active bytes and parts, TTL presence, and the observed net
part-lifecycle byte delta over seven days. The delta adds created, merged,
mutated, and downloaded parts, then subtracts removed parts. It includes
inactive parts awaiting removal and depends on part-log retention. It does not
measure the exact change in active size. Table size is sampled when the report
runs. Catch-up reports use the current size.
