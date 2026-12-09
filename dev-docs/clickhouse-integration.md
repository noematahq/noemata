# ClickHouse integration: coverage and deployment requirements

This document records the ClickHouse pack's coverage, its verification scope,
and the work required to support other deployment types. See
[`clickhouse-observability-revamp.md`](./clickhouse-observability-revamp.md)
for threshold calibration and latency decomposition.

## Direction

1. Monitor ClickHouse servers and clusters, including servers outside Noemata's
   project database.
2. Adapt pages and rules to each deployment's topology, enabled system logs,
   privileges, storage, and settings. Hide panels and rules when their sources
   are unavailable.
3. Identify workloads that cause an alert and workloads it affects when the
   source data supports that attribution.
4. Show each dependent's ClickHouse health alongside server health.
5. Include ClickHouse Keeper health.
6. Use server spans and client traces to investigate queries and attribute
   workload.

## Current state

**Data path.** Frames query `system.*` tables through the project database
connection. Five views (`queries`, `metrics`, `parts`, `catalog`, and `errors`)
expose table aliases and scalars. The collector contribution in
`packages/integrations/clickhouse/src/index.ts` adds a Prometheus scrape and a
`sqlquery` receiver for `system.errors` when the probed server differs from the
project database. The views do not read data from either receiver.

**Pages.** Seven tabs (`overview`, `queries`, `ingestion`, `storage`, `merges`,
`server`, and `errors`) and two entity pages (`queries/{QueryHash}` and
`tables/{Database}/{Table}`). Each page uses sections. The overview shows the
pack's detection records first.

**Rules.** The pack has 52 rules: threshold alerts, change detectors, three SLO
burn rates, and recommendations. Rules group by `Host`, table, or query shape.

**Verification base.** Every reading was checked against one server: ClickHouse
26.8.10.6, single node, four cores, local disk, embedded Keeper, no replicated
tables, async inserts on. Scalars over `replicas`, `detached_parts`,
`crash_events`, `view_executions` and `async_inserts` compile and have not been
compared with rows.

## Assumptions and effects

| Assumption                                           | Implementation                                                                                      | Effect on other ClickHouse servers                                                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| The monitored server is the project database         | Every view reads `system.*` on the project connection                                               | The pages show the project database, not the server the user wants to monitor                                                    |
| One node                                             | Views read local `system.*`; state tables (`processes`, `merges`, `parts`, `replicas`) are per node | On a cluster the pages show the node that answered the request                                                                   |
| ClickHouse is a required integration                 | `@noemata/views/clickhouse_cost` imports `@clickhouse/views/queries`                                | The requirement exists for Noemata as a dependent, not for monitoring                                                            |
| The system logs in `MANAGED_SYSTEM_LOGS` exist       | Tabs read `query_log`, `metric_log`, `asynchronous_metric_log`, `part_log`, `error_log`             | A missing log fails the panel query; `view_failures`, `async_insert_failures` and `server_crashed` ship disabled for that reason |
| Clients send `traceparent`                           | `query_spans`, the execution waterfall                                                              | Without it the waterfall is empty unless the server samples traces itself                                                        |
| The dashboards' own queries are part of the workload | No filter on Noemata's `log_comment`                                                                | On Noemata's store 56% of statements in four hours carried a Noemata `log_comment`; on another server this share is near zero    |
| `fullHostName()` equals `metric_log.hostname`        | `connection_saturation`, `query_concurrency_saturation`                                             | Holds on the request's node only                                                                                                 |

## Deployment variants

Each row lists a deployment property that affects a page or rule. "Verified"
means checked on the live server. Other variants are based on ClickHouse
documentation and need verification on a matching deployment.

| Property       | Variants                                                                                              | What changes                                                                                                                                                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access path    | Project database; another server reachable from it; collector-only access                             | The project database supports direct reads. Another server needs `remote`/`clusterAllReplicas` reads or a second connection. Collector-only access needs views over shipped metrics and `system.errors`; it has no query log.                             |
| Topology       | Single node (verified); replicated; sharded with `Distributed`; ClickHouse Cloud                      | Logs and state tables are per node. Cluster reads need `clusterAllReplicas` and a `Host` dimension. `initial_user` and `is_initial_query` separate client queries from fan-out. Replication and `Distributed` queue pages apply only to matching engines. |
| Coordination   | None; embedded Keeper (verified); separate `clickhouse-keeper`; ZooKeeper                             | Server-side Keeper metrics exist only on a node running Keeper. Separate ensembles need their own endpoint; `system.*` does not expose them.                                                                                                              |
| System logs    | Any subset enabled; any TTL; sampled query log (`log_queries_probability` < 1)                        | Missing logs make dependent panels and rules unavailable. A TTL shorter than a rule window shortens the reading window. Seven-day SLO rules need seven days of `query_log`. Sampling makes counts estimates.                                              |
| Privileges     | Full `system.*` read; read-only monitoring user; row-level restrictions                               | Access restrictions on `system.processes` and `query_log` can hide other users' queries. Workload readings then cover only visible queries.                                                                                                               |
| Storage        | Local disk (verified); several disks and volumes; object storage with a local cache                   | `disk_free` and `disk_filling_up` describe local disks. Object storage needs filesystem-cache, S3 error, and throttling readings.                                                                                                                         |
| Ingest         | Sync inserts; async inserts (verified); `Kafka`, `S3Queue`, materialized views                        | Async insert panels apply only when async inserts are enabled. `tiny_inserts` counts written parts and applies to both insert modes. Engine-fed tables need consumer lag and error panels.                                                                |
| Limits         | cgroup or host memory (verified); `max_concurrent_queries` 0 or set; quotas; workload scheduling      | Capacity rules need the applicable limit. `max_concurrent_queries = 0` means unlimited; `query_concurrency_saturation` omits its reading. The live server has a quota, but no page reads `system.quota_usage`.                                            |
| Trace sampling | Client `traceparent` only (verified, `opentelemetry_start_trace_probability` 0); server-side sampling | Sampling determines which executions have a waterfall.                                                                                                                                                                                                    |
| Version        | 26.8 verified                                                                                         | `metric_log`, `asynchronous_metric_log`, and Keeper table columns vary by version.                                                                                                                                                                        |

**Proposed deployment profile.** A view would read each deployment's available
`system.*_log` tables and TTLs, cluster hosts, replica rows, disk types,
`async_insert`, `log_queries_probability`, Keeper connection, and server version
once per render or workflow run. Pages could select blocks with `@block/case`,
as the Server tab does for replica blocks. Rules could skip missing sources and
record a reason. A profile page could list active and unavailable features.

## Attribution

**Query log fields and distinct values on the live server over four hours:**
`user` (2), `initial_user` (2),
`client_name` (4), `http_user_agent` (5), `address` (11), `client_hostname` (7),
`current_database` (1), `interface` (2), `tables`, the query shape, and
`log_comment`. `log_comment` is free text; Noemata writes JSON with `app`,
`component`, `kind`, `service`, `instance`, `environment`, and `deployment`
when the telemetry resource defines them. Statements in a frame node also
include `plan` (the planned statement's digest), the identity fields `route`,
`frame_id`, `page_id`, `query_route`, `query_frame_id`, and
`query_frame_document_id` (the rendered frame, the page, and the query frame
whose view compiled the statement; see Identity in
`packages/dev-docs/content/frames/param-resolution.md`), and `node` (the
engine node path). A frame-node statement includes `bucket_seconds` and
`window_seconds`, the bucket interval and time range length of its query
context in whole seconds, when the context has them. Workflow statements
include `workflow` (the workflow ref). The server preserves these fields when
it relays browser statements. The `noemata_queries` table in
`@noemata/views/clickhouse_cost` exposes the attribution fields as `Plan`,
`Route`, `FrameId`, `PageId`, `QueryRoute`, `QueryFrameId`, `QueryFrameDocumentId`, `NodePath`,
`DeploymentName`, `BucketSeconds`, and `WindowSeconds`. `log_comment` does
not name the resources a statement read.
The query log's own `tables`, `columns`, and `projections` arrays do, and
`noemata_queries` exposes the Noemata objects among them as
`RollupTargetsRead`, `StoredColumnsRead`, `ProjectionsRead`, and
`MapKeysRead`. `@core/manage.templates.json#/expr/resource_plan_reads` maps rollup
targets and stored columns to declarations through their ClickHouse comments.

**Current attribution.** The Queries tab breaks the workload down by kind,
user, database, and client. `long_running_query` groups by user. Other rules
group by host, table, or query shape. They do not identify callers or affected
workloads.

**Follow-ups.**

- **Contributors on alerts.** A server-level alert (`memory_pressure`,
  `connection_saturation`, `query_concurrency_saturation`, `insert_pressure`,
  the SLO rules) records the leading users, clients, and query shapes for the
  measured resource during its window.
- **Affected consumers.** For an alert window, list the consumers whose queries
  failed, were cancelled or slowed down, and the tables whose inserts were
  delayed or rejected.
- **A consumer entity.** `consumers/{Consumer}` with a consumer defined as user
  plus client, and an optional mapping from `log_comment` keys. Its page shows
  the consumer's calls, failures, latency, rejected statements, throttled
  statements, and accessed tables.
- **Dependency health.** The consumer page answers "is my ClickHouse dependency
  healthy" for one dependent. The page would show its success rate and latency
  alongside server alerts from the same period. The `@noemata` pack could link
  to a consumer page identified by Noemata's user and `log_comment` values.
  `@noemata/views/clickhouse_cost` could provide that consumer's server view.
- **Separate client queries from fan-out.** On a cluster, attribute by
  `initial_user` and `initial_query_id` so shard-local executions are not
  counted as client workload.

## Keeper

**Current coverage.** The Server tab shows the Keeper session count and charts
Keeper hardware exceptions and sessions. `error_watchlist` fires on
`KEEPER_EXCEPTION`; the live server has recorded this error.

**Live server configuration.** The verified server runs embedded Keeper at
`127.0.0.1:9181` as a standalone leader. One `KeeperMap` table uses it for
coordination. ClickHouse 26.8 exposes these sources:

- Client side, on every node that talks to Keeper: `system.zookeeper_connection`,
  `system.zookeeper_connection_log`, `system.aggregated_zookeeper_log`, and 214
  `metric_log` columns for Keeper and ZooKeeper events.
- Server side, on a node that runs Keeper: `system.asynchronous_metrics`
  `Keeper*` (leader and follower state, average and maximum latency,
  outstanding requests, approximate data size, log and snapshot indexes, open
  file descriptors), and the `system.keeper_*` tables.
- Dependents: `ReplicatedMergeTree` tables, `KeeperMap` tables, the distributed
  DDL queue, `S3Queue`.

A separate `clickhouse-keeper` ensemble or ZooKeeper exposes state through
four-letter commands and a Prometheus endpoint. A collector can read those
endpoints.

**Follow-ups.**

- **A Keeper tab.** Client health (sessions, request latency, exceptions by
  kind), server health when the node runs Keeper (latency, outstanding
  requests, leader and quorum, data size, snapshots), and the dependents listed
  above with their state.
- **Rules.** Session expired or reconnecting, request latency, no leader or
  followers below quorum, outstanding requests, data size growth.
- **Attribution.** A Keeper alert lists the dependents it affects: tables that
  turned read-only, `KeeperMap` tables, and the consumers that use them.
- **Separate ensembles.** Decide whether Keeper is a tab of `@clickhouse` or its
  own entity (`keepers/{Ensemble}`) once the access-path design exists.

## Traces

**Current coverage.** `query_spans` reads `system.opentelemetry_span_log`. The
execution drawer shows a waterfall of server spans for one execution, with its
time split, reads, settings, and profile events.

**What the live server has.** Over four hours `query_log` held 245,938 finished
statements and the span log held 125,001 root `query` spans in 23,752 traces.
The server does not sample traces itself. A statement has spans only when the
client sends `traceparent`. A materialized view, `span_log_to_otel_traces`, copies
the server spans except per-part and per-thread detail into `otel_traces` as
service `clickhouse`. Client spans with
`db.system.name = 'clickhouse'` come from `noemata-server` and `noemata-client`.
`system.trace_log` holds profiler samples (`Real`, `CPU`, `Memory`,
`MemoryPeak`), and `system.processors_profile_log` holds per-operator timings.

**Follow-ups.**

- **Attribution through traces.** A server root span has a client span as its
  parent. For a query shape or an alert window, list the calling services and
  span names. This names the endpoint or job behind a query, which `user` and
  `client_name` cannot.
- **Links both ways.** From an execution to its client trace in the
  `@opentelemetry` pack, and from a client database span to the execution.
- **Coverage.** Show the share of executions with spans. An empty waterfall
  then indicates missing trace data.
- **Span log distribution.** The `span_log_to_otel_traces` view is defined in
  the demo manifest. `packages/integrations/clickhouse/src/index.ts` carries a
  TODO to ship it as managed configuration.
- **Profiler data.** Flame graphs from `trace_log` and operator timings from
  `processors_profile_log` answer performance questions and are deferred with
  that topic.

## Follow-ups, in order

| #   | Follow-up                                                                                                                                              | Depends on | Can be verified on the live server                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------ |
| 1   | Design: monitored target and access path. Which ClickHouse a pack instance reads, and how (project connection, `remote`, second connection, collector) | —          | Partly: `clusterAllReplicas('default', …)` works on the one-node cluster |
| 2   | Deployment profile view and page; pages and rules select on it                                                                                         | —          | Yes for the single-node profile                                          |
| 3   | Consumer entity and dependency-health page; link from `@noemata`                                                                                       | —          | Yes                                                                      |
| 4   | Contributors and affected consumers on server-level alerts                                                                                             | 3          | Yes                                                                      |
| 5   | Keeper tab and rules for the embedded and client-side sources                                                                                          | 2          | Yes, embedded Keeper                                                     |
| 6   | Trace attribution and links to client traces                                                                                                           | 3          | Yes                                                                      |
| 7   | Cluster and server entities (`clusters/{Cluster}`, `servers/{Host}`); `Host` as a dimension on every page; fan-out attribution                         | 1, 2       | No: needs a multi-node cluster                                           |
| 8   | Replication events, `Distributed` queue, `Kafka` and `S3Queue` pages and rules                                                                         | 2, 7       | No                                                                       |
| 9   | Object storage panels and rules                                                                                                                        | 2          | No: local disk only                                                      |
| 10  | Separate Keeper ensembles and ZooKeeper                                                                                                                | 1, 5       | No                                                                       |
| 11  | ClickHouse Cloud profile                                                                                                                               | 1, 2       | No                                                                       |
| 12  | Managed system logs: decide on `query_views_log`, `asynchronous_insert_log`, `crash_log`, `text_log` (TODO in `write_config.ts`)                       | —          | Yes                                                                      |

These ClickHouse signals are missing, empty, or unavailable on the live server:

- **Replication (8).** `system.replication_queue` entries with `last_exception`
  and `num_tries`; `active_replicas` below `total_replicas`; `lost_part_count`.
- **Distributed (8).** `system.distribution_queue` backlog, `is_blocked` and
  `broken_data_files`; `system.distributed_ddl_queue` entries that are not
  `Finished`.
- **Kafka (8).** `system.kafka_consumers` exceptions and a stale
  `last_poll_time`.
- **Object storage (9).** `ReadBufferFromS3RequestsErrors`, the `DiskS3*`
  request counters, and the 36 charts of the built-in "Filesystem cache"
  dashboard in `system.dashboards`.
- **Keeper server (10).** The `mntr` fields `zk_avg_latency`,
  `zk_outstanding_requests` and `zk_synced_followers`. The ClickHouse
  documentation gives no thresholds for them.
- **Backups.** `system.backups` rows with `BACKUP_FAILED`.
- **Network.** `NetworkReceiveBytes` and `NetworkSendBytes` read `nan` on the
  live server.
- **Certificates.** `system.certificates` is empty on the live server. An
  expiry rule on `not_after` needs a server with certificate rows.

Verify follow-ups 7 to 11 on matching deployments before relying on their
readings. A two-shard, two-replica cluster with a three-node Keeper ensemble
covers follow-ups 7, 8, and 10.

## Deferred

Performance improvements are deferred. Possible approaches include
accelerators and dashboard query optimization.

- The overview query that lists firing rules and recommendations reads the
  selected range plus seven days of detection records. One execution took 21
  seconds with 8.2 seconds of CPU and 30.9 seconds of CPU wait on nine threads.
  The core `+/detections` page runs the same query.
- Flame graphs and per-operator timings from `trace_log` and
  `processors_profile_log`.
- Index and projection advice that names columns, and explain plans on the
  query shape page.

## Open questions

1. Does one pack instance monitor one target, or does the pack list several
   targets as entities?
2. For a target that only a collector reaches, is a reduced integration
   (metrics and errors, no query log) acceptable, or is direct read access a
   requirement?
3. How is a consumer defined when clients share a user and send no
   `log_comment`: by `client_name`, by address, or by a mapping the operator
   writes?
4. Is Keeper a tab of the ClickHouse page or an entity of its own?
5. Should the pages hide the monitoring tool's own queries by default?
