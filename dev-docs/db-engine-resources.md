# Engine resources: stored columns, skip indexes, projections, and rollups

_Status: The implementation is merged. Remaining work is listed in §7._

This document describes the design as built, the decisions behind it, the verified facts that
justify them, and the open follow-ups (§7). The user documentation is
`packages/docs/content/docs/accelerators/database-resources.md`, and the file schema is
`packages/docs/schema/resources.json`.

A deployment declares database objects in `*.resources.json` files: stored columns, skip indexes,
projections, and rollups. `noemata publish` installs the enabled entries before the revision is
served. The query compiler reads what the database reports as installed. A view table's scalar
bodies, aggregate bodies and predicate read the stored column of each declared expression they
contain (§4.4). A query level that reads one view table and names only the dimensions and measures
a rollup stores reads the rollup (§4.5).

## 1. Decisions

Decisions (2026-09-25), revised during implementation.

1. **`noemata publish` installs resources before the head moves.** A publication whose plan has DDL
   steps requires DDL grants for the publishing principal. Installation and backfill run first, and
   the head is swapped once they complete, so a release switches over with its data in place. A
   resource declared `async: true` opts out: its metadata steps run before the swap, and its
   mutations and backfill converge afterwards.
2. **Publishing again resumes.** A publish with no file changes installs, activates, and settles the
   served revision without moving the head. It resumes a failed installation and repairs drift, such
   as a column dropped by hand. `noemata resource reinstall` runs the same installation for the served revision without publishing draft changes.
3. **Retire keeps a rollup's target and MV for seven days, then `prune` drops both.** Undeclared
   `__nm_*` accelerators get the same seven-day window. The window is fixed in this version.
4. **Physical objects are content-hashed, and a stable view is re-pointed at publication** (§4.5).
   Two revisions can be served at once, and each installs the rollup its own declaration produced.
5. **Rollups are incremental MVs read through a compile-time router.** Stored columns, skip indexes,
   and projections ship in the same version. A level reads a rollup when it names the rollup's
   dimensions and measures and writes only aggregate calls whose states the rollup stores (§4.5),
   and a view table, and a level that reads the table raw, read a stored column where their
   expressions contain the declared expression (§4.4). §7.35 lists the expressions that a query
   writes inline and that read raw rows or the source column.
6. **Identity-preserving rollups are in the first version.** Cumulative counters, rates, levels, and
   cumulative distributions store per-series state, and the validator rejects a rollup whose
   dimensions drop the series identity a measure needs.
7. **Grains divide every coarser `NICE_INTERVALS` bucket in UTC.** Weeks and months are not grains.
   A rollup declares `variants`. Each variant reads from the coarsest finer variant whose grain
   divides its own, when one exists.
8. **Deployment operators decide which resources are installed.** Packs ship
   `acceleration.resources.json` files with `enabled: false` on every entry. The operator enables
   an entry in an `acceleration.resources.overrides.json` file beside the pack file, which
   the integration install preserves. A `*.resources.overrides.json` file overlays a base resources file.
   Operators can also add their own `*.resources.json` files. Validation rejects resources files
   in local directories because local files do not enter a revision and cannot declare database
   objects.
9. **Declarations are explicit.** The compiler does not infer resources from scalars, and a view
   scalar has no `materialize: true` shorthand, which would mix a view's meaning with a deployment's
   storage.
10. **Resource reads are decided per view table and per level from the latest discovery.** A
    compile reads the discovered stored columns, rollups and `unnarrowable` columns of each
    physical table it reads (§4.4, §4.5).
11. **`dev-ws` publishes with resource installation**, as every deployment does. Its packs ship
    every resource entry with `enabled: false`; enable an entry only when installation on the
    shared `otel_*` tables is intended.
12. **Routing to tables users built themselves is out of scope**, as is sampling.
13. **Resource-file overrides are implemented.** Cost attribution for installer statements (§7.20)
    and retention of source rows (§7.28) remain follow-ups.
14. **Late rows below the cutover are an accepted loss** (2026-09-27). A rollup backfills its
    history once, and rows below the cutover that arrive after their day's backfill stay in raw
    only. Forward-only rollups are rejected. §7.1 records the measured error and the fixes kept in
    reserve.

15. **The ledger moves into the file store** (2026-09-27): one file per physical table,
    `.shared/resources/<database>.<table>.json`, in an `eventual` area. Every ledger write runs under the
    namespace install lock, and a stale read errs toward reading raw rows, so the area needs no
    compare-and-swap. An `atomic` area would put coordinator reads on the query path and cannot
    delete entries, which prune needs. Discovery reads one file per table (#1652, §4.6).

16. **Tables are identified by their qualified name** (2026-09-27): the installer and the ledger
    qualify a bare table name with `db.clickhouse.default_database`. Two spellings of one table
    share its ledger and accelerators, and rollup objects carry their database, so a changed default
    database installs rollups in the new database and retires the old ones. The rollup hash reads
    the source as the view names it, and query SQL keeps bare names (#1652).

17. **The ledger records the accelerators the deployment installs** (#1658). The installer records
    each `__nm_*` column, index, and projection before adding it. Retire and prune consider only
    recorded accelerators and keep every other `__nm_*` object on the table, so another
    deployment's accelerators on a shared table are never dropped. They read which accelerators
    exist from the catalog, because discovery keeps one column per stored expression.

18. **Objects the ledger does not record belong to someone else** (#1659). The planner drops leftover
    objects only for a rollup the ledger records as `creating`. Planning fails with
    `ResourceObjectConflictError` when a target, MV, or stable view of a declared rollup exists
    without a ledger entry. This can happen when two deployments on one ClickHouse use the same
    `deployment.name`. Give each deployment a distinct name.

19. **Queries never read retired objects** (#1660). Retirement happens in a publication, which
    moves the revision. Rollup eligibility skips retired rollups (`retired`), and the stored-column
    join skips retired columns. Prune publishes no revision, so an engine that still read a retired
    object would query a dropped table or column until the next revision.

20. **The installer uses the ClickHouse server's clock** (#1661). It reads `now64` once at the start
    of each plan, retirement, and prune, so ledger times match the cutover, the TTL, and insert
    times.

21. **Deployments are not organizational spaces** (2026-09-27). Pages and folders organize frames
    within one deployment. On a database, one deployment installs the resources and other
    deployments read them, and one instance of a deployment runs its shared workflows
    (`deployment-publication.md`, instance kinds). Resources and workflows are expensive, so no
    organizational split may duplicate them. Reader deployments are not built yet (§7.22).

22. **Packs ship resources files and no resource templates.** Each pack entry is one kind entry
    with `enabled: false`, and a deployment enables it in an override file (§4.1, §4.12).
    `templates.resources` holds `partial` and `reference` templates for a deployment's own files,
    as workflow templates do, without `enabled`. A template body is one kind entry, and a `use`
    installs one resource under its own key.

23. **A resource names a table by its alias in the host frame's view.** `column` and `projection`
    name the alias in `table`, and `rollup` names it in `from`. A `<route>#<alias>` reference is an
    error.

24. **One key declares one resource, identified as `<base path>#<key>`.** An entry that an override
    adds or changes keeps the base file's path. Moving or renaming the file, or renaming the key,
    declares a new resource: the old objects are retired and the new ones are backfilled (§7.29).

25. **Template values are resource expressions:** the expressions whose output depends only on
    their inputs, plus `@expr/use` (§4.1).

26. **An index is a property of a `column` entry.** There is no `index` kind. The four index kinds
    are `bloom_filter`, `text`, `minmax`, and `set`.

27. **A rollup's `where` filters the rows it stores.** It is combined with the view table's `where`
    by `AND` in the materialized view and the backfill. A level reads the rollup only when each
    conjunct of that `where` holds for the level (`rollup_filter`, §4.5). A detector filtered on
    `IsApiCall` reads a rollup with that `where` through its own `WHERE IsApiCall`, or through a
    derived view table whose `where` is `IsApiCall`. A page filter value never satisfies a stored
    `where`.

28. **Pack rollups ship the variants `1m` kept 7 days, `5m` 30 days, `15m` 90 days, and `1h` 400
    days** (§4.12).

29. **A rollup stores one column per distinct aggregate state** (#1774, §4.5).

30. **Ledger format 2 holds one list of resources keyed by kind** (§4.6). There is no converter from
    format 1; a deployment reinstalls.

## 2. Scope

Two families of database resources, both declared in files, installed by an engine-specific
installer, and used through a compile-time rewrite:

1. **Accelerators on an existing table.** A column that stores a row expression, typically a Map
   subscript such as `ResourceAttributes['k8s.pod.name']`, a skip index on a column, and a
   projection sorted by columns. They make reads of a hot attribute key cheap.
2. **Rollups of measures.** A pre-aggregated table fed by a materialized view, read when a query
   level's grain, window, dimensions, filters, and measures allow it.

Materializations that join and user-built tables are out of scope (§7.19).

The file format supports four uses:

1. A pack ships resources files with every entry disabled. A user enables an entry in an override
   file beside the pack file, and can replace fields such as a rollup's variants there.
2. An entry names a table of its host frame's view by alias (`spans`).
3. A rollup's `where` filters its rows, so a detector whose view table holds the same `where` reads
   the rollup.
4. Pack pages, views, and detectors read the rollups and stored columns their pack's enabled
   entries install, when their levels name the stored dimensions and measures.

## 3. Verified facts

Measured on the live `otel-demo` deployment (ClickHouse 26.8.10.6), or on a ClickHouse 26.9.1.1629
sandbox (fiddle.clickhouse.com, 50,000 rows, 21 keys per map) where marked **[26.9]**. Other claims
cite the documentation page, PR, or issue they were checked against on 2026-09-25.

### 3.1 Map columns and stored columns

- **`m['k']` reads the whole map.** Since 26.x the analyzer's `FunctionToSubcolumnsPass` rewrites
  `m['k']` into the subcolumn `m.key_k`, which under the default `basic` serialization still reads
  keys and values in full. **[26.9]** `WHERE m['service.name'] = '3'` decompressed 26.1 MB; the same
  filter on a stored `LowCardinality(String)` column read 50 KB. Key existence is cheap, because
  `mapContains` reads only the dictionary-encoded keys stream. Sources:
  https://clickhouse.com/docs/reference/data-types/map and
  `src/Analyzer/Passes/FunctionToSubcolumnsPass.cpp`.
- **ClickHouse does not substitute a stored column for `m['k']`.** `CONSTRAINT … ASSUME`
  substitution needs `optimize_using_constraints`, `optimize_substitute_columns`,
  `convert_query_to_cnf`, and `optimize_functions_to_subcolumns = 0`, and the last one also disables
  the cheap `mapContains` rewrite. The CNF pass does not rewrite `GROUP BY`, so **[26.9]** a query
  with the subscript in `SELECT` and `GROUP BY` fails with `NOT_FOUND_COLUMN_IN_BLOCK`. Open issues
  #65513, #73401, #111939, #121264, and #121267 report missing substitutions and wrong results.
  ClickStack rewrites in its UI for the same reason
  (https://clickhouse.com/docs/use-cases/observability/clickstack/performance_tuning). The compiler
  therefore substitutes.
- **Indexes and projections keyed on `m['k']` are accepted and ignored [26.9]**, because the query's
  `m.key_k` no longer matches the key expression. Both have to be keyed on the stored column. Keyed
  that way, a `_part_offset` projection index read 1 of 293 granules **[26.9]**. A `mapValues` bloom
  filter with 1,000 services kept 187 of 293 granules **[26.9]**, and the ClickHouse observability
  guide calls the default map indexes generally ineffective.
- **A stored column is correct before its backfill.** `ADD COLUMN … MATERIALIZED` changes metadata
  only, and old parts compute the expression at read time **[26.9]**. `MATERIALIZE COLUMN` backfills
  as a mutation that is observable in `system.mutations` and cannot be rolled back. A missing key
  yields `''` from both the subscript and the stored column.
- **A stored column cannot join `ORDER BY` or `PARTITION BY` of an existing table [26.9].**
  `MODIFY ORDER BY` refuses a column with a default expression.
- **Removal order.** `DROP COLUMN` fails while an index or projection uses the column **[26.9]**, so
  removal drops projections and indexes first.
- **The exporter already stores eight keys.** The collector's logs DDL
  (opentelemetry-collector-contrib PR 47720, April 2026) creates `__otel_materialized_k8s.pod.name`
  and seven siblings as `MATERIALIZED ResourceAttributes['…']`, and the live `otel_logs` has them.
  The exporter's `INSERT` lists its columns, and its startup `DESC TABLE` tolerates extra columns.
  Noemata's columns, indexes, and projections therefore do not break ingest. Across all packs there
  are 595 distinct Map subscripts.
- **Resources interact.** A `SELECT * ORDER BY …` projection does not carry materialized columns, so
  a query that reads one stops using `proj_service_time` (measured 2026-09-03). A `WHERE` over a
  text-indexed map expression stops using the projection too. A substitution can therefore make a
  query slower unless the projections carry the stored column.
- **Options not chosen.** The 26.9 `text(tokenizer = keyValuePairs)` index (PR #115579) answers
  `m['k'] = 'v'` from the index alone (135 KB read against 54 MB **[26.9]**). It serves no `SELECT`
  or `GROUP BY`, costs tens to hundreds of MB per part, and the live deployment runs 26.8. Bucketed
  Map serialization (26.3, PR #99200) changes nothing below an average of 32 keys per map unless
  `map_buckets_min_avg_size = 0`. The `JSON` type would change the type of exporter-owned tables,
  and ClickStack keeps Map as its default.

### 3.2 Materialized views and rollup state

- **An MV is an insert trigger.** It sees each inserted block and nothing else: no updates, deletes,
  merges, or dropped partitions. An incremental MV cannot compute a cumulative counter's increase,
  because it never sees the previous sample of a series. For a join only the left-most table
  triggers the MV (https://clickhouse.com/docs/materialized-view/incremental-materialized-view).
- **Source and MV inserts are separate.** A failed MV insert can follow a successful source insert
  (#11909, #104661). By default an MV error fails the source `INSERT`, and the source keeps the
  row. Only the inserting query's `materialized_views_ignore_errors` changes that: a `SETTINGS`
  clause on the MV's query and a definer's settings profile do not (26.8.5, local).
- **Backfill uses a cutover.** The documented pattern creates the MV with `WHERE ts >= cutover` and,
  once the cutover has passed, inserts `ts < cutover` in chunks with an `insert_deduplication_token`
  per chunk (https://clickhouse.com/docs/data-modeling/backfilling). A row below the cutover that
  arrives after its chunk ran reaches neither the MV nor the backfill (§3.6, §7.1). `POPULATE`
  missed concurrent rows before 26.8 and stays non-atomic in `Replicated` databases. Since 26.2
  `deduplicate_blocks_in_dependent_materialized_views` is on by default, so a retried insert does
  not double-count in an MV target.
- **Always use a `TO` target.** Inner tables cannot be swapped or retained.
  `CREATE OR REPLACE MATERIALIZED VIEW … TO` (26.5, PR #100539) keeps the target and needs both
  `CREATE VIEW` and `DROP VIEW`.
- **An MV binds to its source by name** (#105021; the 26.5 regression from PR #98779 was fixed in
  26.5.1.747). The behaviour of `EXCHANGE` on a `TO` target is undocumented.
- **MV comments are not persisted** (#91212), so provenance lives in a Noemata-owned ledger.
- **ClickHouse has no MV-based query rewrite.** #17672 is closed, and the nearest roadmap item,
  user-authored rewrite rules (PR #88234, targeting 26.10), has no rollup semantics. Projections are
  the only database-side rewrite, so the router lives in the compiler.
- **Mergeability per function**
  (https://clickhouse.com/docs/sql-reference/aggregate-functions/reference):

  | Function                     | Merged result                                    |
  | ---------------------------- | ------------------------------------------------ |
  | `count`, `sum`, `min`, `max` | exact                                            |
  | `avg`                        | exact from `sum` and `count`                     |
  | `argMax(v, ts)`              | exact per series                                 |
  | `uniqCombined(17)`           | approximate, deterministic, about 96 KiB at most |
  | `uniqExact`                  | exact; the state grows with cardinality          |
  | `quantileDD` (24.1)          | approximate with a bound that survives merges    |
  | `quantileTDigest`            | approximate; error accumulates over merges       |
  | `quantile` (reservoir)       | approximate and not reproducible after a merge   |
  | `anyLast`                    | depends on insert and merge order                |

  DDSketch is fully mergeable: combined sketches are as accurate as one sketch of the same data
  (https://arxiv.org/abs/1908.10693).

- **`AggregateFunction` states are server-version specific.** Their formats have changed without a
  version bump (#49410). `SimpleAggregateFunction` columns hold plain values and carry no such risk.
- **`AggregatingMergeTree` merges are eventual**, so a query on the target must still `GROUP BY` and
  apply `-Merge`. `-MergeState` merges states and keeps a state, which a cascade needs.
- **`TTL … GROUP BY` rolls rows up in place and is irreversible.** The installer does not use it.
- **Aggregate projections** are used without a compiler rewrite. They share the table's TTL and
  insert path, are skipped under `FINAL` and `SAMPLE` (#46968), and match a coarser grain only
  through nested bucket expressions. They were not chosen for rollups, which need their own
  retention and cascades.

### 3.3 DDL atomicity and retention primitives

- **ClickHouse has no multi-statement DDL transaction.** The atomic units are one `EXCHANGE` pair,
  one `RENAME`, one `CREATE OR REPLACE`, and one `REPLACE PARTITION`
  (https://clickhouse.com/docs/sql-reference/statements/exchange). The installer orders steps so
  that every intermediate state is valid.
- **`RENAME` and `EXCHANGE` do not wait for running queries.** An insert that straddles a swap lands
  in the objects it resolved when it started. The safe cutover is therefore a time boundary with
  both MVs running across it.
- **`UNDROP` cannot hold a retire window.** It works for 8 minutes by default, in `Atomic` databases
  only and not in `Replicated` ones (#56062), and the delay is server-wide. A retire window is
  therefore a ledger entry and a `prune`.
- **`REPLACE PARTITION p FROM staging` is atomic.** It requires the same structure, partition key,
  `ORDER BY`, and projections
  (https://clickhouse.com/docs/sql-reference/statements/alter/partition), and it fires no MV.
- **`ON CLUSTER` DDL is not atomic across hosts.** A single node or a `Replicated` database is the
  safe target for a first version.
- **Refreshable MVs** (production-ready in 24.10) recompute the full query and swap the target
  atomically. `APPEND INCREMENTAL` (26.9, #114152) loses rows when its source is swapped (#120082,
  open).

### 3.4 Other engines

- **Doris** cannot index a `MAP` column and cannot add a generated column with `ALTER`. Its
  equivalent of a stored column is a `VARIANT` typed path or a rebuilt table. Its async MVs
  (`REFRESH AUTO`) rewrite queries in the engine, including a partition union for stale partitions
  (https://doris.apache.org/docs/4.x/query-acceleration/materialized-view/async-materialized-view/functions-and-demands/).
- **DuckDB** has virtual generated columns only, no expression indexes, and no materialized views.
  Its `EXPORT_STATE` aggregate states are undocumented.

### 3.5 How other systems route and version rollups

Semantic-layer routers (Cube, Looker, Malloy, Databricks metric views, Oracle, BigQuery, Doris)
agree on these rules, which §4.5 implements:

1. **Containment.** Query dimensions and filter fields are rollup dimensions or expressions over
   them. A query predicate is the rollup's predicate plus residual conjuncts over dimensions.
2. **Grain.** The rollup grain divides the query grain, with aligned origins and the same time zone.
   Weeks and months are incompatible.
3. **Decomposition.** `sum`, `count`, `min`, and `max` roll up. `avg` and ratios roll up through
   their components. Distinct counts and percentiles need mergeable sketches or an exact match.
4. **Coverage.** The rollup covers the range, or the uncovered part comes from raw rows at a
   boundary where each row is counted once (Pinot hybrid tables, Timescale real-time aggregates,
   Cube `rollup_lambda`).
5. **Tie-break.** The smallest or coarsest eligible source wins (Looker, Malloy). Cube's first match
   in definition order is the documented counterexample.
6. **Explanations.** Elastic names the missing aggregation, Timescale has
   `cagg_rewrites_debug_info`, and Doris `EXPLAIN` lists rejected MVs.

The design copies four lifecycle patterns: content-hashed physical names with a retention window
before garbage collection (Cube keeps a structure version for 30 days); building the new object and
then switching readers in one step (Pinot, Druid, Tinybird); cutover-timestamped definitions that
never rewrite history (M3); and ignoring a changed definition until its data is rebuilt (Splunk).

Known failure modes elsewhere:

- A rollup returns wrong or empty data when the kept aggregation does not match the query (Grafana
  Adaptive Metrics; Thanos #922).
- Pre-computed percentiles cannot be merged again (M3 `P99` tiles, VictoriaMetrics stream
  `quantiles`).
- Raw retention expires before a rollup covers it (Timescale requires `start_offset < drop_after`).
- Late rows land in a bucket that no later refresh revisits. Timescale's invalidation log only
  covers refresh windows, and Pinot's merge watermark never revisits a bucket. Elastic transforms
  and Grafana Adaptive Metrics wait a fixed `delay` before aggregating.

Late data elsewhere (checked on 2026-09-26):

- Observability vendors build user-declared rollups forward only: Datadog, Grafana Adaptive Metrics
  and recording rules, Chronosphere, Splunk metrics pipeline rules, and ClickStack. Backfill is a
  separate, explicit action (`promtool`, Better Stack's `historical_logs` build, ClickStack's manual
  `INSERT … SELECT`).
- They publish an acceptance window for late metric points: Azure 20 min, Datadog 1 h, Grafana
  Cloud 2 h, New Relic 48 h, CloudWatch 2 weeks. Aggregates are not updated for points that arrive
  later, which Grafana documents.
- ClickStack and Kibana use a rollup only when it covers the whole query, and read raw otherwise.
- Engines that maintain aggregates recompute what changed. StarRocks and Doris compare base-partition
  versions and overwrite each stale MV partition. QuestDB recomputes the time ranges of new WAL
  transactions. GreptimeDB re-runs dirty windows up to a sequence number frozen before the run.
  PostHog swaps the daily partitions of its web-analytics tables on a schedule. None of them keeps a
  copy of late rows, and lateness limits are opt-in.
- Oracle partition change tracking, StarRocks, Doris, Snowflake, and BigQuery answer stale or
  uncovered partitions from the base table in the same query, with `UNION ALL` and a
  re-aggregation. The default is exact, and staleness is an opt-in setting.

### 3.6 Late rows and the backfill handoff

Measured on the live deployment on 2026-09-26, and on a local ClickHouse 26.8.5.11 server where
marked **[local]**.

- **Late rows by day.** Over seven days of `system.part_log`, 99.74–99.99% of each `otel_*` table's
  rows landed in the partition of their own UTC day, 0.002–0.11% one day late, and 0.002–0.25% two
  or more days late. Nearly all rows two or more days late came from one replay at 09:00 UTC on
  2026-09-23, which wrote about 1.0M `otel_metrics_sum` rows into the 2026-09-19 partition, about
  1.5% of a 66M-row day. The live `system.part_log` keeps 14 days and trails inserts by about 10 s.
- **Loss of an install at 00:00 UTC on 2026-09-24** (measured on 2026-09-27). Rows inserted later
  into earlier days, all within 20 h of the install:

  | Source                   | Rows lost | Share of 2026-09-23 |
  | ------------------------ | --------- | ------------------- |
  | `otel_traces`            | 10        | 0.00005%            |
  | `otel_logs`              | 151       | 0.005%              |
  | `otel_metrics_histogram` | 50        | 0.0003%             |
  | `otel_metrics_gauge`     | 6,451     | 0.03%               |
  | `otel_metrics_sum`       | 12,402    | 0.017%              |

  A late batch holds one series' rows for a short span. Three host-metric batches of about 4,100
  rows came from one laptop collector through the port-forward, and one host-hour had 4,337 of its
  4,463 rows arrive late. A bucket scoped to that series reads about 3% of its value, while a bucket
  over all hosts is low by 0.35%. Collectors inside the cluster delivered on time.

- **An insert reaches the MVs that exist when it starts [local].** An insert that started before
  `CREATE MATERIALIZED VIEW` committed blocks after it, and none of its rows reached the view. Async
  inserts choose their views at flush, so rows buffered before the view existed reached it. PR
  #108715 describes the same rule. A cut between the backfill and the MV by event time or by block
  number is therefore not exact.
- **Block numbers [local].** Plain `MergeTree` allocates a block number from a table-wide counter at
  commit, under the parts lock, so parts become visible in block-number order. The counter restarts
  from the parts on disk after a server restart. `ReplicatedMergeTree` numbers blocks per partition
  and allocates before the local commit, and 26 of 6,538 concurrent inserts became visible out of
  order. `enable_block_number_column` and `enable_block_offset_column` can be set with `ALTER`. Rows
  in parts merged before that keep their part's minimum block number, and the two columns add 1–55%
  to the table's storage, depending on how series interleave in inserts.
- **`REPLACE PARTITION` drops concurrent writes [local].** Rows an MV committed into the partition
  between the staging `SELECT` and the swap were lost. A swap from an empty staging partition fails
  unless `allow_replace_partition_from_empty_source = 1` (26.6). A plain `MergeTree` staging table
  is accepted into an `AggregatingMergeTree` target.
- **Deduplication tokens [local].** With `non_replicated_deduplication_window > 0` on the target, a
  retried `INSERT … SELECT` with the same `insert_deduplication_token` writes nothing, also across
  partitions and in a downstream MV target that has its own window. The deduplication id combines
  the token with the chunk index, so a retry must produce the same blocks: a retry with a different
  `max_block_size` doubled the rollup.
- **Filters on a control table [local].** An MV with
  `WHERE toDate(ts) NOT IN (SELECT day FROM control)` re-reads `control` for every block, which
  added under 0.5 ms per insert. An MV gated on
  `ts >= cutover OR toDate(ts) IN (SELECT day FROM backfilled)`, with each day marked before its
  backfill, lost no rows under four concurrent writers; inserts that landed between the mark and
  the backfill's snapshot were counted twice (one 50-row insert on three of five days). A scalar
  subquery keeps its first value for the whole insert. In a
  read, `toDate(ts) IN (SELECT day FROM dirty)` prunes partitions like a literal list, and both arms
  of a `UNION ALL` read the same `dirty` rows (`enable_shared_storage_snapshot_in_query`, on by
  default).
- **Insert cost [local].** An async flush of about 870 rows took 4.5 ms with no MV, 8.3 ms with a
  rollup MV, and 9.5 ms with a rollup MV and a second small MV.
- **Commit-order features.** Atomic `POPULATE … TO` (26.8, PR #108715) counts every row once for
  inserts on the same server. `POPULATE` is unsupported in ClickHouse Cloud and in `Replicated`
  databases. `REFRESH … APPEND INCREMENTAL` (26.9, PR #114152) reads by a block-number cursor,
  delivers at least once, keeps the cursor in memory outside `Replicated` databases, and has open
  loss and duplication bugs (#120081, #120082, #121904). `STREAM` reads (26.6, PR #105114) are
  experimental, return no end cursor, and cannot be enabled in Cloud.

### 3.7 Inferred column types and resource expressions

- **Inferred column types (chDB 26.7, `otel_traces` schema).**
  `DESCRIBE (SELECT <expr> AS e FROM otel_traces)` returns the type a stored column needs: `String`
  for a Map subscript, `Nullable(String)` for `nullIf(…)`, `UInt16` for `toUInt16OrZero(…)`, and
  `LowCardinality(String)` for `lower(ServiceName)`. `StatusCode = 'Error'` returns
  `LowCardinality(UInt8)`, which ClickHouse rejects as a column type (error 455). The planner
  therefore keeps `LowCardinality` only for `String` and `FixedString`.
- **Resource expressions without a UI.** `@expr/resolve` evaluates a rollup definition whose fields
  use `@expr/get_context`, `@expr/handlebars`, and `@expr/concat`. `useCompiler` compiles the
  expression with the parameters in context and returns the resolved definition. Workflows run the
  block engine on the server the same way, through `runWorkflowPipeline`.

## 4. Architecture

### 4.1 Resources files

A resources file declares database resources for its host frame's view. Each key under `resources`
defines one entry with a required `enabled` field and either a `column`, `projection`, or `rollup`,
or a `use` of a resource template. `column` and `projection` entries name a table alias in `table`.
A rollup names its source alias in `from`. Each entry can set `async`.

```jsonc
// @frames/services/acceleration.resources.json; its view has `logs` and `spans`
{
  "resources": {
    "pod_name": {
      "enabled": true,
      "column": {
        "table": "logs",
        "expression": "ResourceAttributes['k8s.pod.name']",
        "index": "bloom_filter",
      },
    },
    "by_pod": {
      "enabled": true,
      "projection": {
        "table": "logs",
        "order_by": ["ResourceAttributes['k8s.pod.name']", "Timestamp"],
      },
    },
    "by_service": {
      "enabled": true,
      "rollup": {
        "from": "spans",
        "dimensions": ["ServiceName", "SpanName"],
        "measures": ["Requests", "ErrorRate"],
        "variants": {
          "1m": { "grain": "1m", "retention": "30d" },
          "1h": { "grain": "1h", "retention": "400d" },
        },
      },
    },
    "red": {
      "enabled": true,
      "use": {
        "ref": "@frames/shared/resources.templates.json#/resource/service_red",
        "params": { "variants": { "1m": { "grain": "1m", "retention": "90d" } } },
      },
    },
  },
}
```

- **Enabled.** `enabled` is required on every entry: a boolean or a resource expression that
  evaluates to a boolean. `resolveResourceEntries` evaluates expressions with deployment settings.
  An expression that fails or returns another value produces a `resource_template` issue at
  `<entry>/enabled`, and the entry does not resolve. `ResourceDefinitionNode.holdsExpression` and
  `parts` exclude `enabled`. `declaredResources` creates declarations for enabled entries. A
  disabled entry is validated and installs
  nothing. A disabled `column` entry stores nothing for an enabled projection.
- **Columns and indexes.** A physical-column entry requires `index`. A Map subscript is stored in a
  column, and its index targets the stored column. ClickHouse ignores an index declared on a Map
  subscript when the analyzer is enabled. An expression is stored when it has no index or when a
  projection on the physical table reads its definition key. Otherwise, its index targets the
  expression. The planner
  indexes a stored expression on its stored column.
- **Column types.** When a stored column has no declared `type`,
  `ClickHouseResourceInstaller.plan` asks ClickHouse for its expression type with one `DESCRIBE`
  per table (`typedDeclarations`). The planner preserves `LowCardinality` only for strings. It
  stores string Map subscripts as `LowCardinality(String)`.
- **Rollup `where`.** The rollup's `where` is combined with the view table's `where` in the
  materialized view, backfill and hash. The recorded definition includes the rollup condition, and
  the router requires the level to hold it (`rollup_filter`). A cascaded variant reads rows from a
  finer variant with the same condition. Its backfill applies the condition when it reads the view
  table.
- **Overrides.** Only `.overrides` files can overlay a resources file
  (`frame_overlay_paths.ts`). Validation rejects a resources file in a local directory with
  `LocalResourcesFileError`. `mergeResourcesFileDefinition` merges fields of an entry with the
  same kind. It replaces a `use` entry or an entry whose kind changes. It adds a new key as a
  complete entry. An override entry can set `enabled` alone, and an override entry without
  `enabled` keeps the base value. The override schema accepts only a boolean `enabled`; that value
  replaces the base entry's `enabled`, including a resource expression. The merged document must
  pass resources-file validation.
  The integration install preserves `*.resources.overrides.json` files inside managed pack folders.
- **Frame of the file.** `FrameStore.getFileFrame` returns the deepest frame at or above the resources
  file. An inherited `+/` layer can hold a resources file. The view of that frame carries its
  `scope.where` and bound route parameters. A file under `@frames/services/checkout/` therefore uses the checkout view.
  `ResourcesFileHostError` reports files with no frame or an unbound `{Name}` segment.
  `DeclaredResource.table` stores `<frame id>#<alias>`.
- **Row expressions.** Entries do not read each other by key. `column` expressions, projection
  items, and rollup dimensions resolve on the entry's view table: a row scalar expands to its
  expression, and any other name is a physical column. A projection item that does not expand to
  a physical column reads the stored column of an enabled `column` entry whose expression has the
  same definition key, bound to the projection's view table or to a table in its chain (rule T6
  of `table-bindings.md`). Validation passes the chain's enabled column bindings to the support
  check (`ResourcesFileCheck.chainColumns`); `clickhouseResourceSupport` refuses an item with no
  match, and the installer refuses a projection whose matching column entries are all refused
  (`blockingDeclaration`). A disabled projection needs no enabled column entry.
- **Identity.** Each entry declares one resource identified by `<path>#<key>`. An override keeps the
  base path. `declaredResources` creates one `RollupVariantResource` per variant, named
  `<path>#<key>/<variant>`. `finer` names the source variant (`rollupVariants`).
- **Definition nodes.** A resources document builds one `ResourceDefinitionNode` per entry when it
  parses, from that file only. Its `ResourcesFileDefinitionNode` holds them (`definitions`). A
  `use` keeps its template ref and params. The node of a kind entry without resource expressions
  keeps the entry's table, `async` flag and resource (`parts`). An overlay merge keeps the base
  document's node of each entry and template that the overlay does not name.
  `resolveResourceEntries` resolves the nodes with their templates and the deployment settings
  when the store loads the file. An `index` expression of a `column` entry that evaluates to
  `null` gives a resource without `index`.
- **Templates.** `templates.resources` in `*.templates.json` or `*.resources.json` holds `partial`
  or `reference` templates whose body is one kind entry. The declaring document builds a
  `ParameterizedResourceDefinitionNode` for a `partial` and a `ResourceDefinitionNode` for the body
  of a `reference` when it parses (`resourceTemplates`). `resolveResourceEntries` resolves a `use`
  to the template's node under the using key and applies the `use`'s `async`. A template is
  validated once per node, and a body without resource expressions resolves to the same parts for
  every use. `usedTemplate` (`templates/used_template.ts`, shared with connector and workflow
  templates) finds and validates the template of a `use`. `boundUseParameters` validates the
  params against the template's JSON schema, and the template's node keeps the compiled
  validator.
- **Resource expressions.** Each field accepts a `ResourceExpression`
  (`resource_expression.ts`) or `@expr/use`. `evaluateResourceValue` evaluates expressions with
  template parameters and the store's deployment settings in context. An
  `inline_view` `query` is evaluated the same way. Structured queries also accept
  expressions in `from` slots, `with` CTE bodies, and clause values
  (`inline_view_query.ts`). When validation is enabled, the evaluated query is
  checked against `viewLevelBodySchema`. A change to `.settings.json` reevaluates
  resource fields and inline view queries. Resource expressions
  are the only allowed expressions, including inside referenced expression
  templates. The evaluated entry is validated against its kind schema.
  Plans and rollup hashes use the evaluated values. The admitted expressions are `@expr/case`,
  `@expr/concat`, `@expr/from_settings`, `@expr/get`, `@expr/get_context`,
  `@expr/handlebars`, `@expr/json_parse`,
  `@expr/literal`, `@expr/merge_map`, `@expr/object`, `@expr/struct/query`, `@expr/spread`, and `@expr/use`. An
  expression that reads data, time, or UI state (`@expr/query`, `@expr/timerange`,
  `@expr/url_state`, `@expr/state`, `@expr/workflow_state`, `@expr/changes`), `@expr/cel`, or
  `@expr/raw` fails validation.

**Kinds.** The `table` or `from` alias resolves through the view node to a physical table.

| Kind         | Field        | Meaning                                                                              |
| ------------ | ------------ | ------------------------------------------------------------------------------------ |
| `column`     | `table`      | A table alias of the host frame's view.                                              |
|              | `expression` | A row expression in view vocabulary.                                                 |
|              | `type?`      | The stored type. When absent, the planner asks ClickHouse for the expression's type. |
|              | `index?`     | `bloom_filter`, `text`, `minmax`, or `set`.                                          |
| `projection` | `table`      | A table alias of the host frame's view.                                              |
|              | `order_by`   | Row expressions: physical columns or expressions that column entries store.          |
|              | `columns?`   | Row expressions the projection carries, like `order_by`.                             |
| `rollup`     | `from`       | A table alias of the host frame's view.                                              |
|              | `dimensions` | Physical columns, row scalars, or row scalars defined under `as`.                    |
|              | `measures`   | Measures and aggregate scalars of the view table, or aggregates defined under `as`.  |
|              | `where?`     | A condition in view vocabulary, combined with the table's `where`. Part of the hash. |
|              | `variants`   | At least one variant by key, each a `grain` and an optional `retention` (§4.5).      |

What a `column` entry installs depends on its expression (verified on chDB 26.7):

| Expression                                       | Installs                                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| A physical column (`Body`)                       | The index only.                                                                                          |
| A Map subscript (`SpanAttributes['session.id']`) | A stored column and its index. View tables read the stored column in place of the subscript (§4.4).      |
| Any other expression (`lower(ServiceName)`)      | An index on the expression. A column is stored only when a projection on the table reads the expression. |

Index kinds:

- `bloom_filter` serves equality, `IN`, and `has` on high-cardinality values.
- `text` serves token search (`hasToken`, `LIKE`) in text such as log bodies.
- `minmax` serves range filters on values that follow row order.
- `set` serves equality on values that cluster in row order. It does not help when each block
  contains many values.

**Templates.** A template body contains one kind entry. Resource references use the
`#/resource/<name>` segment. Workflow references use `#/workflow/<name>`.

```jsonc
// @frames/shared/resources.templates.json
{
  "templates": {
    "resources": {
      "service_red": {
        "partial": {
          "parameters": {
            "type": "object",
            "properties": {
              "variants": {
                "type": "object",
                "default": {
                  "1m": { "grain": "1m", "retention": "7d" },
                  "5m": { "grain": "5m", "retention": "30d" },
                  "15m": { "grain": "15m", "retention": "90d" },
                  "1h": { "grain": "1h", "retention": "400d" },
                },
              },
            },
            "additionalProperties": false,
          },
          "template": {
            "rollup": {
              "from": "spans",
              "where": "IsEntrySpan",
              "dimensions": ["ServiceName"],
              "measures": ["Requests", "Errors", "DurationP95"],
              "variants": { "@expr/get_context": "variants" },
            },
          },
        },
      },
    },
  },
}
```

Resources have their own file kind for four reasons:

1. **Ownership.** Views and measures come from managed pack files, which `install_frame_packs.ts`
   restores on every integration install. Which resources are installed is a deployment's decision about
   its own volume. The operator makes that decision in files the integration install preserves: overrides of
   pack resources files and the deployment's own resources files.
2. **Span.** A joining materialization would read several view tables, and a per-table map has no
   place for it.
3. **The local rule** is one check on the file name.
4. **Meaning and storage stay separate**, as in Databricks metric views and Looker aggregate tables.

Declarations are candidates for installation. The rewrite reads an installed object only through
a declaration reachable from the view table a query level reads (§4.4). A column the exporter
created is used when a reachable entry declares its expression; a projection installed by hand is
not read.

### 4.2 Neutral contracts

In `packages/sql/src/shared/compile/`:

- **`CompileOptions.levelTable`** (`compile_query.ts`) returns a `LevelTableReplacement`
  (`level_table_replacement.ts`) for the spec a level reads its sole view table as, or `undefined`
  for the declared spec. `compileLevel` calls it once for each level whose bare `FROM` names one
  view table, after the level's nested and subquery levels are compiled and before reachability.
  It receives a `LevelTableRead` (`level_table_read.ts`): the alias, the declared table spec, the
  select, the level's render context and the level's demand. Reachability, promoted aggregates,
  the table projection, scan narrowing and source columns read the returned spec. The
  replacement's `inline` maps the structural key of each inline aggregate of the demand to an
  aggregate scalar of the spec. Before reachability, the compile replaces each mapped call in the
  level's select items, `HAVING` and `ORDER BY` by an identifier of that name. A demand call that
  a non-empty map lacks throws `UnmappedInlineAggregateError`. The compile does not call the option
  for a relation level, or for a subquery that reads the table of its enclosing level.
- **`levelDemand`** (`level_demand.ts`) walks the level's own clauses once and reads no scalar or
  aggregate body. `LevelDemand` holds the row scalars and physical columns the level reads outside
  aggregate scalars and inline aggregates (`rows`), the aggregate scalars it reads (`aggregates`),
  the inline aggregates (`inline`), the names bound above the table, each `GROUP BY` element and
  `WHERE` conjunct with the names it reads, and whether the level folds rows. An output alias read
  in `GROUP BY`, `HAVING`, `ORDER BY` or a `GROUPING(…)` argument reads as its item. An inline
  aggregate is an aggregate call (`aggregate_call`, or a `function_call` the dialect names an
  aggregate) in a select item, `HAVING` or `ORDER BY`, keyed by its structural key, with the rows
  and the bindings its arguments read; a call written several times is one entry. `unaliased` holds
  the first call that a select item without an alias reads. The walk refuses a set operation or a
  `VALUES` node (`set_operation`); a join, a second relation or a `WITH` (`relation`); an aggregate
  call in `WHERE` or `GROUP BY`, a call whose arguments read an aggregate call, an aggregate scalar,
  a binding that aggregates, a window, a subquery or unreadable text, text that calls an aggregate,
  a measure written inline or a binding that aggregates (`inline_aggregate`); a window function or
  named window (`window`); text the dialect cannot read (`unreadable`); `*` or a column matcher
  (`dynamic_columns`); a subquery or a relation argument (`subquery`); and a column qualified by
  another name than the alias (`qualified_name`). A refusal inside the arguments of a call names the
  call.
- **`CompileOptions.tableFacts`** (`compile_query.ts`) returns the facts of a physical table, whose
  `unnarrowable` columns the compile omits from scan predicates.

In `packages/db/src/shared/resources/` (the contract a dialect adapter implements):

- **Source analysis** (`table_source.ts`) resolves physical scans through unchanged projections.
  Resource resolution and discovery use the same analysis as rollup construction. Definition expansion checks that every physical dependency is exposed exactly once.
  Selector matching belongs to the dialect. Unresolved sources keep their authored SQL.

- **`InstalledResources`** (`installed_resources.ts`) describes one physical table. It holds stored
  columns keyed by the structural key of the stored expression, each with `exact` (whether the
  column type equals the expression type apart from `LowCardinality`); skip indexes; normal
  projections; `rollups: InstalledRollup[]`; and the `unnarrowable` columns under text indexes. An
  `InstalledRollup` holds the target table, the name and stable view, the hash, `grainMs`, the
  target columns that may hold `NULL` (`nullableColumns`), dimensions, measures, `from`, `ready`,
  `retired`, the covered range, `retentionMs`, the recorded definition over physical columns
  (`definition`), and the owner declaration.
- **`ResourceUse`** (`resource_use.ts`) describes a resource a compiled statement read or skipped:
  a `rollup` read with its grain and the window ends that read raw rows (`RollupEdges`), a
  `skipped_rollup` with a `RollupRefusalCode` and a reason, or a `stored_column`. The refusal codes
  are listed in §4.5.

In `packages/frames/src/shared/db/`:

- **`DBDriver.resources: DBResourceDriver`** (`resources/resource_driver.ts`) has `discover`,
  `supports`, `projectionItem`, `columnKey` (the key of the installed column that stores a `column`
  declaration's expression, which `ResourceNode.columnKey` keeps), `rollupOffer` (the offer of a
  rollup declaration, §4.5), and `rollupRawRows` (the raw-edge arm of a rollup read). Each statement
  compile reads the latest resources node of each table it reads (`PlanCompilation.discovered`).
- **The plan steps** (`ResourceStep`, `ResourceAction`, `ResourceBackfill`) are ClickHouse's, in
  `packages/clickhouse/src/shared/db/resources/resource_steps.ts`: publication and the CLI go
  through `ClickHouseResourceInstaller`, so no neutral `plan` exists.
- **Authored types** (`resources/db_resource.ts`): `ResourceDefinition` is the variant of §4.1, and
  `DeclaredResource` is a named entry with `table` (`<host>#<alias>`), `async`, `host`, and
  `resource`.
  `FrameStore.resourceDeclarations()` lists them.
- **`ResourceChecks { dialect, supports }`** is built by `resourceChecksOf(driver)`. The CLI calls
  `projectResourceChecks(project)`, which returns none for a project without a database.
- **Shared rollup modules a driver composes:** `RollupShape`, `RollupMeasure`, and `RollupLeaf`
  (`resources/rollup_shape.ts`; the leaf states are `sum`, `min`, `max`, `uniqCombined`,
  `quantileDD`, `state`, `any`, `series`, and `buckets`) and the grain and field helpers
  (`rollup_grain.ts`, `rollup_fields.ts`).
- **Routing modules** (`resources/` unless named otherwise): the offer (`rollup_offer.ts`,
  `rollup_offer_relation.ts`), the installed join (`rollup_tables.ts`), the match
  (`rollup_match.ts`), eligibility and the route choice (`rollup_eligibility.ts`,
  `rollup_route.ts`), the read (`rollup_edge_relation.ts`, `../rollup_read_bounds.ts`), and the
  compile's routing (`../rollup_routing.ts`, `../compile_route.ts`, `../compile_resources.ts`).
  ClickHouse supplies the planned offer (`clickhouseRollupOffer`, `rollup/rollup_offer_plan.ts`)
  and the raw-edge arm (`ClickHouseRollupRawRows`, `rollup/rollup_raw_rows.ts`).
- **Stored-column modules:** the join of declared and installed columns
  (`resources/stored_column_join.ts`), the substitution (`resources/substitute_stored_columns.ts`),
  and the per-instance specs (`resources/stored_column_tables.ts`).
- **`RevisionTableCache<T>`** (`revision_table_cache.ts`) caches per-table facts per deployment
  revision (§4.9).

### 4.3 ClickHouse discovery

`discoverClickHouseResources` (`packages/clickhouse/src/shared/db/clickhouse_discover.ts`) reads one
`UNION ALL` catalog query. The query returns `MATERIALIZED` and Map columns from `system.columns`,
skip indexes from `system.data_skipping_indices`, normal projections from `system.projections`, and
the rollup targets that exist in the table's database from `system.tables`. `DBEngine.bind` discovers
every physical table of a view in one `discover(tables)` call: one catalog query whose rows name
their database and table, and one ledger read, in parallel. An entry whose target is missing is left
out. A stored column the ledger records as retired is marked `retired`. A stored Map
subscript's type is the map's value type. Other stored expressions get their types from one
`DESCRIBE`, which runs only when needed. On the live `otel_logs`, discovery went from 118 ms over 5
requests to 51 ms over 1.

A declared column whose expression matches an existing column, such as the exporter's
`__otel_materialized_*`, is satisfied and installs nothing.

### 4.4 Reachable declarations and stored columns

**Reachable declarations.** Each resources-file entry binds to the view table named by its alias in
the hosting frame's view. A file under a concrete route binds to the pattern frame's table and keeps
the route values. A view relation holds the resources declared on it (`relationResources`), and a
table chain reaches the declarations bound to each base in it (`reachableBindings`). A
resources-file edit builds the view of the hosting frame and the views that import it again, so the
next compile of every table chain that reaches the edited frame reads the edit. A compile reads an
installed stored column or rollup only through an enabled reachable declaration. The physical
table's `unnarrowable` columns constrain scan narrowing whether or not a declaration reaches them.

**The join** (`storedColumnJoin`). For each view table, the `column` declarations reachable from
it are joined with the installed columns of one discovery of its physical table. An enabled
declaration reads the installed column filed under its key (`DBResourceDriver.columnKey`), so a
column that another declaration or the exporter created serves a declaration of the same
expression. If the filed column is unusable, the declaration reads its owned column only when the
ledger records an expression with the same key. This also allows for catalog spelling changes,
such as ClickHouse changing `nullif` to `nullIf`. The declaration does not read an owned column
whose ledger entry records another expression, such as one installed before the declaration
changed. A joined column is `exact`, substitutable and not retired, and its name does not identify
a scalar of the view table. The declared expression is not a bare name, and each name it references
resolves to the same lowered scalar node in the view table as in the declaring table, or to a
physical column in both. The join maps the structural key of each declared expression, parsed in
the scope of the view table, to its column. A column installed as `if(condition, branch, default)`
whose branch keeps the column's type (`InstalledColumn.scoped`) also maps the branch, when the
condition is a conjunct of the declaring table's predicates and no other joined expression has the
branch's key.

**The substitution** (`substituteStoredColumns`). The view table's scalar bodies, aggregate bodies,
whole-partition bodies, determined expressions and predicate with the route predicates are walked
once from each root. The outermost subexpression whose structural key the join holds is replaced
by the stored column's identifier. A bare name is not replaced. Inside the body of the scalar `S`,
an expression that references `S` is not replaced, because `S` there reads the physical column it
shadows. A subquery stays whole, because it reads the names of its own `FROM`. Text the dialect
does not parse stays whole too, which includes every lambda, because a lambda parameter can shadow
a column or scalar of its name. For each joined column, the spec gains an internal row scalar of
the column's name that reads it, because the table CTE's `SELECT *` omits a `MATERIALIZED`
column. A level that selects columns dynamically projects such a scalar only when it reads it,
and projects every other internal scalar of the table. A view table whose `from` is a tagged
query reads no stored column, because its rows may not
expose the physical table's columns.

**Level expressions** (`StoredColumnJoin.levelExpressions`). The join also maps the structural key
of each joined expression to the internal row scalar of its column. A level that the rollup routing
leaves on its table, over a table whose join is not empty, gets a `LevelTableReplacement` of its
declared spec with these expressions (`ScalarExpressions`). `withReplacedExpressions` then reads
each such expression that the level writes, such as `SpanAttributes['http.route']` in a select
item, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY` or the argument of `countIf`, as the scalar. Both
expressions are compared by structural key in the name space of the view table, where each name
reads a scalar or a physical column of the table. An expression of the level is replaced only when
none of its names and not the scalar name is an output alias of the level, a name the level's
`WITH` binds, or a binding above the table. A name qualified by the table alias, such as
`spans.SpanAttributes['http.route']`, has another structural key and reads the map. A bare name is
not replaced, the outermost match wins, and subqueries and unparsed text, which includes every
lambda, stay whole. When the level also writes an expression in a select item without an alias, a
`WITH` entry, a named window, or text that names one of its references, the expression is replaced
in no clause. The output column name of the unaliased item stays the same, and a grouped level
reads the expression alike in every clause. A walk that builds no nodes checks the level's
clauses first, so a level without a matching expression costs no rewrite. The compile records each
replacement in `CompileResources`, whose uses list the stored columns the level read. A level that
a rollup answers reads the rollup's replacement, and a level over a table without joined columns
gets no replacement.

**Specs per view instance** (`StoredColumnTables`). The specs a view instance's levels read for a
view table are the relation's own specs, or the substituted specs under the table's latest
discovery. A table that reaches no `column` declaration reads no discovery. A compile records the
stored columns of each substituted spec it read in `CompileResources`, except for a table that a
rollup read replaced. The substituted specs keep the join, whose level expressions hold one entry
per joined expression.

### 4.5 Rollups

**Shape and names.** `ClickHouseRollupShape` names the target `<ns>_rollup_<name>__<hash8>`, where
`rollupPhysicalName` makes `<name>` from the entry key, the variant key and the first 6 hexadecimal
characters of the resources file path's SHA-256.
The target is an `AggregatingMergeTree` with `PARTITION BY toDate(bucket)`, `ORDER BY` the
dimensions and then the bucket, and a `TTL` from `retention`. Dimensions-first ordering suits
per-entity pages, which filter on leading dimensions. The MV is named `…_mv` and carries the cutover
filter. The stable view `<ns>_rollup_<name>` selects from the current target, for ad-hoc
queries and external tools. The hash covers the source table and timestamp column (or the finer
variant's hash), the grain, and the definition keys of what the rollup stores: the timestamp, each
dimension's definition, the `where` conjuncts, each row scalar, and each state with its merge. A
definition key is the structural key of a node's comparison form, so a change of spelling
that stores the same rows keeps the target. Retention is excluded, so a retention change keeps the
table.

**Variants.** Each variant installs a target table, a materialized view, and a stable view. Variants of
one rollup have distinct grains. A variant reads the coarsest finer variant whose grain divides its
grain. Its materialized view selects from that variant's target. The finest variant reads the
view table and applies the `where`. Retention is per variant: a coarse variant keeps its rows after
the finer variant's TTL deletes the rows they were built from, because TTL deletion does not reach
a materialized view. A cascaded variant's content hash includes the finer variant's hash, so
rebuilding the finer variant rebuilds the coarser ones (§7.30). `variants` is a resource
expression, so a partial template can take it as a parameter.

**Rendering** (`rollup_ddl.ts`). The rollup query selects dimensions, a time bucket, and aggregate states from its source rows. `withRowScalars` adds row scalars in dependency order, one subquery per level. Each level removes scalar names from `*` and adds the scalar expressions under those names. A scalar replaces a same-named physical column. Later levels read the replacement value. This keeps name resolution consistent across analyzer modes and `prefer_column_name_to_alias` settings.

The materialized view query pins `CLICKHOUSE_PINNED_SETTINGS` except `session_timezone` and `count_distinct_implementation`. It also sets `transform_null_in = 0` and includes source `MATERIALIZED` and `ALIAS` columns in `*`. ClickHouse applies these settings when the view runs on insert. The inserting session still controls `session_timezone`, `enable_analyzer`, and `short_circuit_function_evaluation`. The backfill, probe, and target-table creation set the query settings plus `session_timezone = 'UTC'` and `enable_analyzer = 1`.

The target table removes `LowCardinality` from non-string dimension types. For example, `StatusCode = 'Error'` over a `LowCardinality(String)` source column produces `LowCardinality(UInt8)`; the target column uses `UInt8`. ClickHouse rejects numeric `LowCardinality` columns by default.

A `column` resource dimension is rendered as `<expr> AS <name>`. The shape rejects the dimension when another dimension, stored column, or table filter reads `<name>`, because ClickHouse would resolve that reference to the alias.

**Session dependence** (`session_dependence.ts`). The shape checks each dimension insert, reached
row scalar, stored-column insert, and table filter. It refuses date/time functions without a time
zone argument, date arithmetic, casts to date/time types without a zone, and functions that read
session state, such as `timezone()`, `getSetting()`, and `currentUser()`. Calendar fields read from
typed columns, such as `toHour(Timestamp)`, are accepted. The check matches function names because
shape derivation has no argument types. `counter` and `level` sample timestamps use
`toDateTime64(<timestamp>, 9, 'UTC')`.

**Query-bound names** (`QUERY_BOUND_NAMES` in `rollup_measure_plan.ts`). The shape rejects a
dimension insert, referenced row scalar, stored-column insert, or filter that reads `_time_bucket`,
`_time_interval`, `_time_grain`, `_time_range`, `_time_start`, or `_time_end`. The query that reads
the rollup binds these names; a materialized view cannot resolve them. `_time_grain` describes the
time range represented by one output row. It can differ from the rollup grain.
A measure may use query-bound names outside its aggregate. The rollup stores the aggregate, and the
query evaluates the remaining expression.

**Non-deterministic functions** (`nondeterministic_functions.ts`). The shape checks each dimension
insert, reached row scalar, stored-column insert, and table filter. It refuses functions that may
return different values for the same row: the non-aggregate functions the pinned ClickHouse
(`packages/clickhouse-sql/scripts/pin.ts`) reports with `deterministic` set to 0 or unknown, plus
`runningConcurrency` and `hasThreadFuzzer`. The check also recognizes the function spellings
ClickHouse calls without parentheses, such as `today` and `CURRENT_TIMESTAMP`. Both lists are in
`packages/clickhouse-sql/artifacts/catalog.ts`, written by `pnpm --filter @noemata/clickhouse-sql
generate` from a server of the pinned version. When a part has a session dependency, the shape
reports only that reason.

**Placeholders.** A resource reads its view table bound to the values of the
route that hosts its resources file (`ParameterizedViewRelationNode.bound`). The route
predicates compare their columns with string literals of the values. Each
placeholder whose name the route binds holds the literal of its value in the
table's predicate and expression scalars, and `_host_frame_id` is a string
scalar of the host frame id. `rollup_shape.ts` binds the same values as
literal nodes in dimension expressions, the rollup's `where`, stored-column
inserts, and reached row scalars (`ParameterizedViewRelationNode.bind`). A part that still reads
a placeholder is refused. The content hash includes the bound values through the recorded
definition.

**Stored state per aggregate** (`planAggregate` and `planLeaf` in
`packages/clickhouse/src/shared/db/rollup/rollup_measure_plan.ts`). A routed read and a query that
names the stable view read the stored columns with the functions in the third column.

| Aggregate                                               | Stored                                   | Read                    |
| ------------------------------------------------------- | ---------------------------------------- | ----------------------- |
| `count`, `sum`                                          | sum                                      | `sum`                   |
| `min`, `max`                                            | min, max                                 | `min`, `max`            |
| `avg`                                                   | sum and count                            | ratio of the sums       |
| `uniq`, `uniqCombined`, `uniqHLL12`, `uniqTheta`, …     | `uniqCombined` state                     | `uniqCombinedMerge`     |
| approximate `quantile*` and `quantiles*`                | `quantileDD` state                       | `quantileDDMerge`       |
| `argMax`, `argMin`, `maxMap`, `minMap`, `sumMap`, `any` | `<fn>State`                              | `<fn>Merge`             |
| `counter`, `level`, `distribution` measures             | per-series state by temporality and kind | reduced per series      |
| `rate`                                                  | counter samples and elapsed span         | sum of per-series rates |
| `uniqExact`, `quantileExact*`, `DISTINCT` forms         | refused at declaration                   | (§7.3)                  |

- Rollup dimensions and measures take names or `{ as: { name: expression } }`. The resources
  check validates each expression as a view scalar.
- Every stored aggregate supports the `If` combinator. A filtered `min` or `max` stores a tuple of a
  selection flag and the value; the flag is 1 for a `max` and 0 for a `min` on selected rows.
- A rollup stores one column per distinct state (`sharedColumns` in `rollup_shape.ts`), keyed by
  the structural key of its insert and its merge, so the levels of `quantile(p)(x)` share one
  sketch and `count()` under two names shares one sum.
- A `uniqCombined` state over a Nullable argument merges to NULL when it holds no value, where
  `uniq` returns 0.
- An `OrNull` leaf also stores `<column>_count`, the count of rows with non-NULL arguments; a group
  whose count is 0 aggregated no value. `countIfOrNull`, `uniqIfOrNull`, and `quantilesIfOrNull`
  are refused, because ClickHouse returns NULL for them only for a group without rows; the
  `…OrNullIf` forms work. `maxMap`, `minMap`, and `sumMap` have no `OrNull` state.
- A cascade reads its source rollup with `…MergeState`.
- A cumulative counter, rate, level, or cumulative distribution needs the series identity in the
  dimensions, because an incremental MV never sees the previous sample (§3.2). The validator refuses
  the rollup otherwise.

**Cumulative counter states.** For each series, epoch, and bucket, a cumulative counter stores the
first and last selected samples as tuples of flag, sample time, and value (`sampleTuple`), and the
highest and lowest selected values in `__max` and `__min`. A selected sample has the flag 1. Each
stored state is a `min` or `max`, so its value does not depend on sample insert or merge order.
Partial rows of one bucket stay separate until they merge. A row's rise is the positive step from
the last sample of the preceding row in its epoch to the row's first value, plus the rise from the
first value to the maximum, plus, when the minimum is below the first value and the last value is
below the maximum, the rise from the minimum to the last value. This equals the per-sample rise when
each row contains at most one drop, the drop falls below the row's first value, and later values
stay below the earlier maximum.

**Rate measures** (`planRate`).

- A rate stores its counter's states. A cumulative rate stores the counter's first, last, minimum
  and maximum states; the dimensions must include the series identity and accumulation start.
- Every rate rollup requires `counter.nullable: false`, and a cumulative rate also requires
  `counter.monotonic: true`. `planRate` checks these guarantees at declaration; validation does not
  check source rows.
- A delta rate requires the series identity and stores first/last sample tuples beside a
  `sumMap` state of `toFloat64(value)` (`floatSumState` in `rollup_float_sum.ts`). Each exponent
  maps to an Int128 subtotal of signed significands; infinities and NaNs use separate count bins.
  The state holds one entry per exponent present, up to 2,047 finite bins and three non-finite
  bins; target merges and cascades add the integer subtotals. A rollup that stores only a delta
  counter's sum cannot answer its rate.

**Scan narrowing.** The compiler narrows a raw table to the rows its aggregates read
(`reachedScopeUnion`). For a level that folds rows, narrowing applies to lowered measures. The
query returns no group for rows outside those measures' filters. A folding level that reads a
rollup applies the same narrowing to the rollup read, so the rollup returns the same groups as the
raw table (`RollupLevel.narrowing`, see **Match** below).

**Measure filters** (`measuredRows` in `rollup_shape.ts`). The rollup shape uses `tableScopeUnion`
to derive filter dimensions and the rows stored by the rollup:

- **Filter dimensions.** For each stored aggregate, the shape computes the scan predicate for a
  level that reads that aggregate. It splits the predicate into conditions at `AND` and `OR`. Each
  condition becomes a `__nm_filter_<hash8 of its definition key>` dimension unless a declared dimension
  computes it or the table or rollup filter fixes it. Filter dimensions sort before declared
  dimensions.
- **Rows.** When every stored aggregate has a scan predicate, the shape combines those predicates
  and adds the result to the materialized view's filter. A table or rollup filter can already
  satisfy the combined predicate. Aggregate scalars such as `countIf(…)` have no scan predicate in
  a grouped level; a rollup that stores one keeps every row.

A cascaded variant stores the filter dimensions of its source and reads the rows its source kept.

**Routing.** A rollup is a view table over its target with the source table's names: a matched
level compiles against it with the unchanged compile, and no expression of the level is rewritten.
Routing runs in five steps. The offer depends on the declaration alone, the installed join on the
view instance and the discovery, the demand and the match on the level, and the route on the
execution.

**Offer** (`RollupOffer`, `rollup_offer.ts`). The driver builds the offer of a rollup declaration
(`DBResourceDriver.rollupOffer`), and the declaration's `ResourceNode` keeps it
(`ResourceNode.rollupOffer`). The offer has two parts:

- The names part holds the dimension and measure names the declaration lists, each with the source
  scalar behind it: a scalar of the source view table, a scalar the declaration defines under `as`,
  or `null` for a physical column. It also holds the conjuncts of the declaration's `where`.
  `serves(name)` answers without planning whether the offer could serve an aggregate name: a listed
  measure, an aggregate scalar that a listed measure reads (`stored`), a measure of the source table
  that no field names, or an aggregate scalar of the source table whose references are all names
  the offer could serve (`served`). The planned part decides whether a measure that no field names
  is served. `derived` lists, once per declaration, the row scalars of the source table that the
  declaration does not list and whose references are dimensions listed by their source names or
  other such scalars, with the listed dimensions each reads. A scalar with a window or with
  references that cannot be read is not derived. A dimension under `as` holds another value than
  the source name it shares, so a source body never reads it.
- The planned part (`offer.planned`, `RollupOfferPlan`) is built on its first read. It holds, for
  each dimension, whether its value is constant within a series (`series`) or within an epoch
  (`epoch`). Planning plans each measure of the source table that no field names once, and serves
  it when the rollup stores every state of its plan and of the measures it depends on; such a
  measure reads the stored columns of the declared measures. A planned state and a stored state
  compare by merge encoding and the definition key of the bound insert (`StateKeys`), so
  `countIf(IsError)` reads the state stored for `countIf(StatusCode = 'Error')` when `IsError` is
  `StatusCode = 'Error'`. The keys of both sides come from `declaredTableKeys`, the definition
  keys of the declared table with the route's values bound, which the relation node keeps as
  driver facts; they expand the declared scalars, not the stored columns a compiled spec
  substitutes. The planned part holds the stored column of each state by that key
  (`storedState`). An aggregate expression scalar of the source table that no field names and that
  calls an aggregate function, such as `Failures: countIf(IsError)`, is served when each call of
  its body reads its own stored states or reads the states of its form without its condition
  filtered by the condition (rule 4); planning decides it once per declaration
  (`statesRead`, `rollup_state_reads.ts`). An expression scalar that the view table's classification,
  which lowers the measures, classifies as an aggregate and that reads only readable measures is
  served with its own body, such as `MemUsedShare: MemUsedBytes / nullif(MemBytes, 0)`. For each
  derived scalar the planned part holds the bound body and whether it is constant within a series
  or an epoch (every dimension it reads is), or refuses it when its body calls a
  non-deterministic function or reads a refused derived scalar (`derived`). The pinned
  ClickHouse catalog reports `arrayJoin` as non-deterministic, so a body that gives a row
  several rows, such as `arrayJoin(mapKeys(Attributes))`, is refused
  (`rollup_derived_names.integration.test.ts`). For each served measure the planned part holds the read (the
  target columns of its states and the dimension columns its read scalars read, such as the
  identity of a series, the scalars of the read relation, and its requirements: the window, the dimensions a level may group and filter
  by, and the target columns that must not hold `NULL`) or the reason the target cannot read it
  back. It also holds the filter dimensions, the measure filter conditions that the declared
  dimensions compute with the expression over the dimension columns that computes each
  (`computed`), both indexed by the structural key of the condition (`storedCondition`), the
  conjuncts of the rows the rollup keeps (`keptRows`), and the definition keys of the declared side
  (`definitions`): the name of each dimension that stores an expression (a dimension under `as`, or
  one listed by the name of an expression scalar) by the key of its expression
  (`dimensionDefinedAs`), and the key of each conjunct of the bound source table's predicate and of
  the declaration's `where` (`storesWhere`, `storedWhereDefinition`). It also holds the bucket column `_bucket`, each variant
  with its grain, hash and target or the reasons installation refuses it, and the read relation
  (`rollupReadRelation`): a view table over the target whose dimensions and bucket are columns,
  whose readable measures are scalars of their names that read the stored states, whose derived
  scalars have the source table's bodies, and whose timestamp is `_bucket`.

The offer holds no window, clock or installed state, and exists for disabled declarations and for
declarations no database installed.

**Installed join** (`RollupTables`, `rollup_tables.ts`). For each view table of a view instance,
the join holds the enabled rollup declarations reachable from the table (`ReachableRollup`) and,
for the table's latest discovery, those that own an installed rollup (`InstalledRollupDeclaration`).
An installed rollup belongs to a declaration when its owner declaration starts with
`<path>#<key>/`. On its first read, a declaration joins its installed rollups with the accepted
variants of its planned offer by owner name and content hash. An installed rollup whose hash no
variant has was installed from another definition and is refused as `unreadable`. A table that
reaches no rollup declaration reads no discovery.

**Demand** (`levelDemand`, §4.2). The compile asks for the level's demand only when its sole view
table has an installed rollup. A refused demand refuses every installed rollup of the table:
`set_operation` and `relation` as `not_alone`, every other code as `inline_expression`. The
demand lists each distinct aggregate call that the select items, `HAVING` and `ORDER BY` write
themselves (`LevelDemand.inline`), with the names and the bindings its arguments read, and the
first call that a select item without an alias reads (`LevelDemand.unaliased`). A call inside
another call, a call in `WHERE` or `GROUP BY`, and a call over an aggregate scalar refuse the
demand.

**Inline calls** (`LevelInlineCall`, `rollup_match.ts`; `ClickHouseRollupInlinePlanner`,
`rollup_inline_plan.ts`). The compile plans each distinct call of a matched level once, on the
first match that reads the call, through the planner the driver gives the level
(`DBResourceDriver.rollupInlinePlanner`). The ClickHouse planner plans the call as an unnamed
aggregate of the level's view table (`planAggregate`): its states with their stored-state keys,
the read over the stored columns, and its requirements. The keys are those of the level's
relation (`declaredTableKeys`), so a call over a scalar whose body reads an installed stored
column keys its states over the declared body. A conditional call also has the read of its form
without the condition (`RollupInlinePlan.unfiltered`), planned on the first read. A call has the scope that the view
table's classification gives an aggregate scalar of the same body: the disjunction of its
filters, or none for a call that reads every row. The plans belong to the compile's
`RollupLevel`, and nothing about a call is kept after the compile: no offer, relation node, query
node or resource node holds one.

**Match** (`matchRollup`, `rollup_match.ts`). The match of a level with one declaration does not
depend on the window, on the time of the read or on a variant. A pre-check of the declared names
(`answersByName`) refuses a declaration that cannot answer the level without allocating, and the
match then gives the refusal. A name that fails the pre-check passes when the declaration lists a
dimension that stores an expression or a `where`, and a `WHERE` conjunct or a `GROUP BY` element
that reads the name has a definition key that the planned offer indexes (see **Replaced forms**
below). A level matches when all of these hold:

1. The level groups, selects `DISTINCT`, or reads an aggregate name or call (`ungrouped`).
2. The level's view table reads no tagged `from` (`not_alone`), and buckets the timestamp the
   declaration's source table buckets (`timestamp`).
3. Each name the level reads outside an aggregate is a dimension the declaration lists, a derived
   scalar the planned part defines, or `_time_bucket` when the level has a bucket (`dimension`).
   A derived scalar reads the dimensions behind it; each stored row holds one value of each, so
   the scalar has one value per stored row and gives the same groups and filters as the raw rows.
   `_ts`, the timestamp of each row, is refused. A name that only stored conjuncts read needs no
   dimension (rule 7), and neither does a name that only the arguments of aggregate calls read
   (rule 4). A conjunct or element whose names fail may read a dimension by its definition key
   (**Replaced forms**).
4. Each aggregate name the level reads is one the offer serves (`measure`): a listed measure or
   aggregate scalar, an aggregate scalar a listed measure reads, a measure of the source table whose
   states the rollup stores, or an aggregate scalar over such names. Each aggregate call the level
   writes reads no binding above the table, each name its arguments read satisfies rule 5, and the
   rollup stores every state of the call's plan (`measure`): `count()` reads the state of a stored
   `count()`, `countIf(IsError)` the state of `countIf(StatusCode = 'Error')`, `avg(x)` the sum and
   count of a stored `avg(x)`, and `quantile(0.95)(x)` the sketch of any stored quantile of `x`.
   A call with an exact form of a sketch, such as `uniqExact` or `quantileExact`, or with no rollup
   state, such as `count(DISTINCT x)`, is refused. A call with an `If` combinator whose own states
   the rollup does not store reads the states of its form without the condition, such as `count()`
   for `countIf(McpConnectionStatus = 'failed')`, when the condition reads only dimensions and
   derived scalars (rules 3 and 5) and calls no non-deterministic function, and when the call has no
   `FILTER` clause, which ClickHouse rejects beside the `If` combinator. The query model reads
   `count() FILTER (WHERE c)` as `countIf(c)`. Each merge of the read
   gains the `If` combinator with the condition: `sumIf(Requests__0, McpConnectionStatus =
'failed')`, `uniqCombinedMergeIf(…)`, `quantileDDMergeIf(…)`. A stored row holds one value of
   each dimension and derived scalar, so it holds the condition for every source row it
   aggregates or for none, and the merge aggregates the source rows that hold the condition. The
   condition's dimensions join the dimensions of the read, in the target arm and the raw-edge arm.
   The rules on the stored `where` and the kept rows read the call itself (rule 7): its condition
   is its scope, and the unconditional form reads every row the rollup keeps.
5. Each name resolves to the same scalar node in the level's view table as in the declaration's
   source table, or to a physical column in both, and so does each name its definition
   references. A dimension also answers a name that the level's table defines with an
   expression of the same structure as the scalar the dimension stores, when neither holds a
   placeholder and each name the expression reads satisfies this rule, such as `code_edits`'
   `EditLanguage: Attributes['language']` beside a dimension
   `{ as: { EditLanguage: "Attributes['language']" } }`. A scalar whose definition reads a value
   of the host route differs from its declared scalar and is refused (`dimension`, `measure`).
6. Grouping-sets keys read no common name (`grouping_keys`). ClickHouse fills a key absent from a
   set with its default, but may keep a value it shares with a present key, and a rollup stores
   each key as its own column.
7. Each conjunct of the declaration's bound source table and of its `where` holds for the level
   (`rollup_filter`). It holds when it is a conjunct of the level by structural key: of the level's
   view table predicate keyed with the route's values, of its select's `WHERE`, or of its filters.
   It also holds when every aggregate name and call the level reads reads only rows of a scope
   that implies it, and a folding level narrows its scan to such rows. A folding level does not
   narrow by the filter of a call, so a call's scope holds a stored `where` only for a level
   without a grouping, such as `SELECT sumIf(Duration, StatusCode = 'Error') FROM spans` over a
   rollup that keeps `StatusCode = 'Error'`. A `WHERE` conjunct that equals a stored
   conjunct and has the form `n`, `NOT n` or `n = <literal>` is a stored conjunct: when no other
   clause of the level reads `n`, `n` needs no dimension, and the read gives the target a scalar
   `n` of the value every stored row holds (`RollupMatch.constants`). When no conjunct holds a
   stored conjunct by structure or by scope, the match compares the definition key of the stored
   conjunct (`storedWhereDefinition`) with those of the level's `WHERE` conjuncts as written, so
   `WHERE StatusCode = 'Error'` holds a stored `where: "IsError"` defined as that comparison, and
   `WHERE IsError` holds a stored `StatusCode = 'Error'`. A page filter compiles its value to a
   placeholder, so its conjunct never equals a stored conjunct (`filter_value_routing.test.ts`).
8. Each conjunct that the level's view table adds over the source table, each other `WHERE`
   conjunct, and each filter of the level reads only dimensions and derived scalars
   (`rollup_filter`). An added conjunct of the same structure as a measure filter condition reads
   the condition's `__nm_filter_*` column or the expression of the dimensions that compute it. The
   conjuncts the read applies to the target replace each derived scalar with its body, because the
   target and the raw rows of the edges hold only the dimension columns. A page filter or an
   added conjunct over a physical column that the definition of a dimension reads is refused as
   `inline_expression`; the match keys only the level's own `WHERE` conjuncts and `GROUP BY`
   elements (**Replaced forms**).
9. Installation accepts at least one variant (`unreadable`), and the planned offer reads each
   demanded measure back (`measure`).
10. A measure that folds the samples of a series is read only when the level groups and filters by
    dimensions or derived scalars constant within each series or epoch, besides the time bucket,
    and groups by no position (`measure`). A filter column is not constant within a series.
11. No output name of the level is a column or helper scalar that the read reads, or the scalar
    `__nm_inline_<n>` of a call (`output_name`). ClickHouse reads a select alias before a column of
    that name. A select item without an alias that reads an aggregate call or a replaced row
    expression is refused (`output_name`), because ClickHouse names the output column after the
    item's text, which the read changes.
12. A folding level's narrowing maps onto the target: a conjunct that the rollup fixes drops, a
    conjunct of equal structure to a filter condition reads its `__nm_filter_*` column, one of
    equal structure to a condition the declared dimensions compute reads the expression over
    those dimensions (`Attributes['type'] = 'input'` reads `MetricType = 'input'` beside a
    dimension `MetricType` defined as `Attributes['type']`), and any other conjunct reads only
    dimensions and derived scalars. A folding level that does not narrow must hold the
    conjuncts of the rows the rollup keeps (`rollup_filter`). The narrowing follows the compile's
    reach of the level: the names it reads, the table's predicate and their references, with the
    body each aggregate promotes, so a table with whole-partition scalars routes. A reached scalar
    whose references cannot be read refuses (`rollup_filter`).

A variant whose target stores `NULL` in a column that a cumulative counter's sample chain reads is
skipped as `measure`. The match holds the dimension and measure names the read reads, the
conjuncts the read applies to the target (the added table conjuncts, the filters and the mapped
narrowing), the stored column of each state of each call (`RollupMatch.inline`), the replaced
expressions (`RollupMatch.replaced`), and the candidate variants.

**Replaced forms** (`replacement`, `rollup_match.ts`). When the match of a level as written refuses
because a name outside aggregates is no dimension (rule 3) or because the level does not hold a
stored conjunct (rule 7), the match keys each `WHERE` conjunct and `GROUP BY` element whose names
no dimension, derived scalar or time bucket answers. A `GROUP BY` element that names an output
alias keys the alias's item. The key is the definition key of the whole conjunct or element over
the physical columns of the level's view table, with the route's values bound
(`RollupInlinePlanner.definitionKey`, `declaredTableKeys`). A conjunct whose key is a stored
conjunct's is satisfied, and a conjunct or element whose key is a dimension's definition reads
that dimension: `WHERE DurationMs >= 2000` reads `LongWait` beside
`{ as: { LongWait: "DurationMs >= 2000" } }`, `GROUP BY ResourceAttributes['service.name']` reads
`ServiceName`, and `WHERE ErrorMessage != ''` is dropped for a rollup whose `where` holds that
conjunct. A miss keeps the refusal of the level as written. The match then runs rules 1 to 12 on
the demand of the level under the replacement (`LevelTableRead.demandWith`), and the compile
replaces the expressions in the level (`LevelTableReplacement.rows` and `satisfied`, §3.3 of
`query-compile-phases.md`). Each stored row holds one value of each dimension and holds every
stored conjunct, and the raw arm of a read with edges groups the raw rows by the dimension
definitions and keeps only the rows of the installed definition's `where`
(`ClickHouseRollupRawRows`), so both arms hold the replaced conjunct and the dropped conjunct for
every row they read. A dimension matched by definition takes its own `series` and `epoch` flags
(rule 10). These are refused or not keyed:

- An expression that holds a placeholder, a subquery, a window, text the dialect only tokenizes or
  a non-deterministic call has no key.
- A conjunct or element that reads an output alias of the level is not keyed.
- A dimension name that the level binds above its table refuses (`dimension`), and so does one that
  is an output alias whose item is neither that name nor an expression mapped to it
  (`output_name`); the inserted identifier would resolve to the binding or the alias.
- A select item without an alias that is or holds a replaced expression refuses (`output_name`,
  rule 11).

A level that matches by its names computes no key. The pre-check keys each expression that reads
a failing name once per compile, and skips a declaration whose index the keys miss.

**Route** (`chooseRollupRoute`, `rollup_route.ts`; `rollupEligibility`, `rollup_eligibility.ts`). For
each candidate variant, in discovery order, eligibility checks that the variant is ready
(`not_ready`) and not retired (`retired`), that its grain divides the level's bucket interval
(`grain`), that the level has a window (`no_window`) holding a whole bucket (`window_edges`), and
that the covered range after retention holds the whole buckets at the compile's time
(`not_covered`). A read without raw edges comes before a read with raw edges, then the coarsest
grain, then the first candidate. The chosen route is raw, or a candidate with the window ends that
read raw rows (`none`, `start`, `end`, `both`). The choice writes the window and the whole buckets
into `RollupRouteBounds` and allocates nothing. Browser windows are rounded to the bucket grid
(#1470): the step is 1m for 1h ranges, 5m for 6h, 15m for 24h, and 2h for 7d. Workflow windows
align with schedule boundaries.

**Read** (`RollupRouting.levelTable`, `rollup_routing.ts`). The level's sole table spec becomes the
spec of the read relation over the chosen target, under the level's alias. The time scalars read
`_bucket`, and each measure name reads the stored states. The read relation defines an aggregate
scalar `__nm_inline_<n>` for the `n`th call of the demand with the call's read over the stored
columns, such as `sum(Errors__0)` for `countIf(IsError)`, and the compile replaces each call in the
select items, `HAVING` and `ORDER BY` by that name (`LevelTableReplacement.inline`, §3.3 of
`query-compile-phases.md`). The compile also replaces the row expressions and drops the satisfied
conjuncts of a replaced form; the read defines every dimension by name, including those under `as`. A window of whole buckets reads the
target with the match's conjuncts and the covered buckets (`rollupBucketWhere`). Any other window
reads `rollupEdgeRelation`: the `UNION ALL` of the target's whole buckets and the raw rows of the
edges, aggregated into the same states by the dimensions and the bucket from the installed
definition (`ClickHouseRollupRawRows`). Both arms read only the columns the level demands (the
dimensions, the bucket, the filter columns, the states of the demanded measures and calls, and
the dimension columns their read scalars read, such as the identity of a series) and apply the
match's conjuncts. The raw arm applies them in the select over its grouped rows, and selects the
edges with an `OR` of the two edge ranges. Final aggregation, measure windows, `HAVING`, ordering
and limits run above the union. The bounds of the whole buckets are `Int64` placeholders,
`_rollup_covered_start` and `_rollup_covered_end`, suffixed `_<n>` for the `n`th routed level of a
compile after the first (`RollupBoundNames`), so one statement serves every window of its route.
The edge choice has no scan-cost estimate: a raw edge scan grouped by the stored dimensions can cost
more than one raw scan, particularly for a short window.

**Prepared statements per route.** A compile records each route it chose (`CompileRoute`) in its
reads (`CompileReads.routes`). An instance statement keeps one prepared statement per route
(`InstanceStatement`, §4.9). `ViewCompiler.rereads` chooses the route of each routed level again
at the compiler's time (`CompileRoute.holds`), which writes the bounds the occurrence binds, and
an occurrence whose routes and other reads equal an entry's executes that entry. The compiler's
clock is `ViewCompilerOptions.now`.

**Not-ready rollups.** A table whose discovery holds a rollup that is not ready is read again in
the background by the first compile that asks for it 30 s after its last read
(`UNREADY_ROLLUP_MAX_AGE_MS`, `create_db_engine.ts`). A rollup whose backfill completes is read
without a new revision. The new discovery node differs from the one a prepared statement recorded,
so the next occurrence compiles again.

**Resource uses** (`CompileResources`, `compile_resources.ts`). A compile records the levels it
matched with rollups and the table specs with stored columns it read. `uses` builds the
`ResourceUse` list on read: per routed level the rollup read and each skipped rollup with its
refusal, then the stored columns of each table spec that no rollup read replaced. Only tests read
`uses` (`rollup_differential.ts`); no telemetry records it (§7.9).

**Refusal codes** (`ROLLUP_REFUSAL_CODES`, `resource_use.ts`):

| Code                | The level does not read the rollup because                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_alone`         | it reads the table beside another relation, a set operation, a `WITH`, or a view table with a tagged `from`                                                                                                                                                            |
| `inline_expression` | it reads an expression no name answers: an aggregate call where the demand cannot list it, unreadable SQL text, a window function, `*`, a subquery, or a filter over a physical column that a dimension's definition reads                                             |
| `unreadable`        | installation refuses every variant, or the rollup was installed from another definition of its declaration                                                                                                                                                             |
| `timestamp`         | its view table has no timestamp, or another one than the rollup buckets                                                                                                                                                                                                |
| `ungrouped`         | it reads rows without grouping or aggregating them                                                                                                                                                                                                                     |
| `grouping_keys`     | its grouping-sets keys read a common name                                                                                                                                                                                                                              |
| `dimension`         | it reads a name outside an aggregate that no dimension stores and no derived scalar defines, in an expression whose definition key no dimension or stored conjunct has, or that the rollup stores with another definition, or binds a dimension's name above the table |
| `measure`           | it reads an aggregate name or call the rollup does not store or read back, a conditional call whose condition reads a name no dimension stores, a per-series measure under a grouping or filter that splits a series, or the variant stores `NULL` in a sample chain   |
| `rollup_filter`     | the rollup keeps rows the level does not hold, or the level filters by a name no dimension stores                                                                                                                                                                      |
| `output_name`       | an output column has the name of a column the read reads or of a dimension that replaces an expression, or a select item without an alias reads an aggregate call or a replaced expression                                                                             |
| `not_ready`         | the ledger marks the rollup not ready                                                                                                                                                                                                                                  |
| `retired`           | the ledger marks the rollup retired                                                                                                                                                                                                                                    |
| `grain`             | the grain does not divide the level's bucket                                                                                                                                                                                                                           |
| `no_window`         | the level has no time window                                                                                                                                                                                                                                           |
| `window_edges`      | the window holds no whole bucket                                                                                                                                                                                                                                       |
| `not_covered`       | the rollup does not hold the whole buckets of the window at the time of the read, after its retention                                                                                                                                                                  |
| `coarser`           | a rollup of a coarser grain answers the level                                                                                                                                                                                                                          |
| `raw_edges`         | another rollup answers the level without raw edges                                                                                                                                                                                                                     |

**Subquery levels** (`compile/subquery_levels.ts` in `packages/sql`). A subquery whose `FROM`
reads only one view table compiles as a separate level. The compiler uses the view spec and
context of the enclosing level. Each subquery level has its own `WITH` clause and table definition.
Stored-column substitution, scan narrowing, and rollup routing apply to that level under the same
conditions as a top-level query. A level that holds a subquery in an expression, such as
`ServiceName IN (SELECT …)`, reads no rollup (`inline_expression`).

- **Positions.** The compiler checks subqueries in `FROM` clauses, aliases, join sides, `WITH`
  entries, set-operation arms, `IN (<subquery>)`, and scalar expressions at any depth. It wraps a
  compiled set-operation arm in `SELECT * FROM (…)`. ClickHouse applies the first arm's `WITH`
  clause to the other arms.
- **Materialized CTEs.** A `WITH name AS MATERIALIZED (…)` entry compiles as a level, the same as
  a plain entry. Compilation preserves `MATERIALIZED` around the body's query level. ClickHouse evaluates the body once per statement when `enable_materialized_cte = 1`;
  `defaultQuerySettings` sends that setting with data queries, and rollup DDL does not use it.
  Parsing a `MATERIALIZED` CTE inside `WITH RECURSIVE` throws `MaterializedRecursiveCTEError`,
  because ClickHouse 26.8 rejects that form with `UNSUPPORTED_METHOD`.
- **Names bound outside the subquery.** A subquery differs from a top-level query only in the names
  its enclosing selects bind. A subquery stays in the level that holds it when it names a scalar of
  an enclosing `WITH`, or qualifies a name with a table or alias of an enclosing `FROM` (a
  correlated subquery). A separate level would read such a name as a column of the subquery's
  table, because ClickHouse resolves both kinds of name through the added `WITH` (verified on 26.8).
- **Enclosing CTEs.** A subquery that names an enclosing CTE, such as
  `usage AS (… FROM host_processes WHERE (HostName, ProcessPid) IN (SELECT Host, Pid FROM members) …)`,
  compiles as its own level without the enclosing `WITH` names in its spec, so `members` resolves to
  the user's CTE. ClickHouse resolves CTE body names where the CTE is read (verified on 26.8), so
  the nested level's definitions could replace those names. The subquery stays in the enclosing
  level when a CTE it reaches, directly or through other CTEs, has a body that names a view table,
  view scalar, or aggregate of a view table. A CTE body compiled as its own level has no such
  enclosing names. A subquery inside a nested level also stays when it names an entry of a
  surrounding `WITH`, because the compile does not inspect that entry's body. The names checked
  include each table's row scalars: a moved `IN` subquery sits in the table CTE, whose select list
  defines them.
- **Tables named like their physical table.** A view table stays in the enclosing level when its
  alias matches its physical table's name. Inside `spans AS (… FROM spans WHERE …)`, a nested
  `FROM spans` reads the outer definition and its scan narrowing.
- **Context.** A compiled subquery has an empty level context. Rendering fills it with the
  enclosing level's context.

### 4.6 Installation and the ledger

**Planning.** `planClickHouseResources` (`clickhouse_resource_plan.ts`) renders a column as
`ADD COLUMN __nm_<hash> … MATERIALIZED … CODEC(ZSTD(1))` followed by a `MATERIALIZE COLUMN`
mutation, then indexes and projections. A column name hashes its type, expression definition, and
codec. An index name hashes its expression definition and type. A projection name hashes the
selected and ordered column names. The planner reuses an installed column when its structural key
and value type match the declaration, or when its name matches the planned name. Name matching
covers ClickHouse expression normalization, such as `nullif` to `nullIf` or `CASE WHEN` to
`multiIf`.

`planClickHouseRollups` (`rollup/rollup_plan.ts`) plans the target, materialized view, and backfill.
Their queries bind module-level templates in `rollup_ddl.ts`; list slots hold dimension and state
select items, and other slots hold the source, bucket, and filters. DDL surrounding each query
remains text. Plan steps are
`metadata`, `cutover`, `mutation`, `backfill`, `ledger`, `drain`, or `swap`.
Removal drops projections and indexes before columns.

**Installer.** `ClickHouseResourceInstaller` (`resources/resource_installer.ts`) has `plan`,
`retiring`, `assertGrants`, `install`, `activate`, `converge`, `retire`, `planPrune`, `prune`, and
`ledgers`.

**Ledger.** One JSON file per physical table in the file store's `resource_ledger` area,
`.shared/resources/<database>.<table>.json` (`resource_ledger.ts`, `resource_ledger_store.ts`), with
A bare table is qualified by the default database (decision 16). Format 2 stores one `resources`
list sorted by name. Every entry records its `kind`, `name`, `declaration`, `host`,
`created_at_ms`, `retired_at_ms`, and `retain_until_ms`. The retention deadline is seven days after
retirement (decision 17):

- `column` and `index` add `expression` and `type`; `projection` adds `order_by` and `columns`. All
  three add `materialized_at_ms`, set when their `MATERIALIZE` mutation completes. Discovery marks a
  recorded object without this timestamp as unmaterialized. The planner schedules its mutation
  again.
- `rollup` names its target qualified with its database, and adds `hash`, `state` (`creating` →
  `backfilling` → `ready` → `retired`), `cutover_ms`, `covered`, `shape`, and `ready_at_ms`. The
  shape's `definition` records what the rollup stores as SQL over the source table's physical
  columns: the timestamp, each dimension, the `where` conjuncts, and each stored column's state
  with its merge, all expanded the way the materialized view evaluates them (`recordedDefinition`
  in `rollup_shape.ts`). A cascade records its source's dimensions and rows. Discovery parses it
  into `InstalledRollup.definition` and leaves out a rollup whose definition does not parse.

A format-1 ledger fails with `LedgerFormatError`; the operator drops its objects, deletes the file,
and publishes again. Changes are `record`, `update` (rollup progress), `materialized`, `own`,
`retire`, `reinstate`, and `remove`. Plans change the ledger through `ledger` steps of
pure `LedgerChange`s, which the step runner applies at the server's clock; every change runs under
the install lock. The installer reads the server's clock once at the start of each plan,
retirement, and prune (decision 20). Every engine gets a `ResourceLedgerReader`: area layers on the
server and in the CLI, and `POST /internal/deployment/resource_ledger` in the browser.

**Rollup installation.** A rollup that the ledger records as `creating` first drops the materialized
view and target that an interrupted installation may have left. A `drain` step between the drops
waits for inserts that can still write to the target. The drain runs in the installation phase,
also for an `async` rollup. Planning refuses a rollup whose target, MV,
or stable view exists without a ledger entry (decision 18). The ledger entry is written
as `creating`, then the target is created. The `cutover` step then:

1. Runs the MV's query over at most a million of the last hour's source rows with `FORMAT Null`. A
   failure stops the installation with `ResourceProbeError` before the MV can fail inserts into the
   source. A cascade skips the probe, because its source rollup is still empty.
2. Reads the server's clock and creates the MV with a cutover 30 s later, aligned to the second, or
   to the source grain for a cascade. A cutover on the rollup's own grain would make an hourly
   rollup's publication wait up to an hour.
3. Reads the server's clock again. When the creation finished after the cutover, the MV may have
   missed rows at or after it, so the step drops the MV, waits for the inserts that started while it
   existed (`ResourceDrainError` after 60 seconds), drops and recreates the target without the rows
   the MV wrote, and creates the MV again with a later cutover, at most three times
   (`ResourceCutoverError`). Without the recreated target, the backfill below the later cutover would
   count the rows between the two cutovers again. The wait reads `system.processes`, so every plan
   that creates a rollup needs `SELECT` on it.
4. Records the cutover and moves the entry to `backfilling`. The cutover is empty while a rollup is
   `creating`.

The runner reads the filled range from the ledger and resumes from that point. It waits until
server time is 30 s past the cutover (`BACKFILL_SETTLE_MS`). Then it queries the UTC days below the
cutover that contain source rows (`renderRollupBackfillDays`). The runner inserts one chunk per
listed day, newest first. Each chunk has a deduplication token. Empty days receive no chunk. Rows
that arrive below the cutover after their day's chunk, or on a day that was empty at listing, remain
in raw storage (§7.1). The materialized view and backfill can write the same bucket. ClickHouse
merges those rows in the target. The ledger marks the entry `ready` after the backfill finishes.
The stable view then points to the target.

The listing filters and groups by `toDate(<time column>)`, which returns a date in the column's
time zone. `session_timezone` does not apply to a column that declares its own time zone. When a
table uses the same partition expression, ClickHouse answers the grouping from partition
metadata. Each date spans at most two UTC days, so expanding the UTC days between its minimum and
maximum timestamps returns exactly the UTC days that contain its rows. The filter includes one
`toDate` day on either side of the UTC range because every time zone's offset from UTC is less than
a day. The `otel_*` tables and rollup targets use that partition expression. On live
`otel_traces`, the 30-day listing on 2026-11-23 read 89 rows in 37 ms and returned the same 26 days
as grouping by `toDate(Timestamp, 'UTC')`, which read 76M rows in 1.9 s. A table with another
partition expression requires a scan of its time column.

A cascade reads the source table before `heldFrom` and the finer variant from `heldFrom` onward
(`renderCascadeBackfill`). The day listing queries the source table and finer variant for their
respective ranges. If the finer variant is not ready when the plan is created, the backfill reads
the source table for the full range.

**Step runner.** `run_resource_steps.ts` polls mutations in `system.mutations`. An `async` entry
runs only its metadata and cutover steps before the head swap.

**Lock.** `coordinatorInstallLock` takes the coordinator lease `resources/<deployment name>` from
planning until publication releases it. The lease expires after 60 seconds and renews every 20
seconds. A held lease raises
`ResourceInstallLockedError`, and a lost lease raises `ResourceInstallLockLostError`.

**Grants.** Every installer statement declares the privileges it needs on the table or view it
touches (`ResourceStatement.grants`). Before any step runs, `assertResourceGrants` runs one
`CHECK GRANT` per table or view with all of its privileges, and one per privilege only on a table
that fails. `CHECK GRANT` applies roles, wildcards, partial revokes, and the
privilege hierarchy, and answers for tables that do not exist yet. Ledger steps need no privilege.
A plan with no steps needs no grants.

**Stable views.** `rollupObjectsQuery` reads the declared rollups' targets, MVs, and stable views in
one `system.tables` query per table. A ready rollup whose stable view does not select from its
target is re-pointed with `CREATE OR REPLACE VIEW` by the next publish. The same rows detect the
objects of another deployment (decision 18).

**Retention change.** The installer runs `MODIFY TTL … SETTINGS mutations_sync = 2` on the target
and then updates the ledger, which moves the covered start forward.

**Retire and prune.** Each ledger rollup that the new head does not declare is marked retired,
including one left by a lost compare-and-swap, and so is each recorded accelerator that no
declaration names. Retire reinstates a retired accelerator that is declared again, and forgets a
recorded one that the catalog no longer lists. `acceleratorsQuery` lists the `__nm_*` objects on a
table for both steps. `prune` drops retired rollups and retired recorded accelerators once
`retain_until` has passed, projections and indexes before the columns they read.
`pruneResources` (`resources/prune_resources.ts`) reads the head and plans the prune under
the installation lock. The CLI's `noemata resource prune` command and the scheduler's
`resource/prune` command (`noemata-scheduler/src/workflow_commands.ts`) both call it; the
scheduler command uses the instance identity. For each source table, `planPrune`
drops the stable views and materialized views, waits in a `drain` step, then drops the targets and
removes their ledger entries. An insert resolves its table's materialized views when it starts.
An insert that started before a view was dropped can still write to its target. Dropping the target
while that insert runs can fail with `ABORTED` ("Storage has been shutdown"). The `drain` step
lists running `Insert` and `AsyncInsertFlush` queries in `system.processes` and polls until they
finish. It fails with `ResourceDrainError` after 60 seconds. Target drops use `IF EXISTS`, so the
next prune can drop a target left by a failed run. Before dropping each materialized view, prune
records an `invalidate` ledger change that clears the rollup's cutover, filled range, and ready
time. If the target remains after prune fails, a later publication that declares the rollup plans
it as `creating`. Publication drains inserts, drops the target, recreates the target and view, and
backfills the rollup. A rollback is a publication of an earlier tree. Publication recreates
declared accelerators. A retired rollup inside its retention window is found by its hash and
returns to `ready`. A retired rollup's data cannot be regenerated after the raw source expires.

**Declared tables.** `resolveResourceEntries` evaluates `managed` and `retention` expressions in a
`table` entry into literal values in a `TableDeclaration`. A `retention` expression that returns
`null` produces a declaration without retention. `ClickHouseResourceInstaller.plan` compares
enabled entries (`ResourceDeclarations.tableDeclarations`) with the catalog, in
`packages/clickhouse/src/shared/db/tables/`:

- `planDeclaredTables` (`table_plan.ts`) groups the entries by qualified table and runs two reads in
  parallel. `readTableCatalog` reads `system.tables`, `system.columns`, `system.databases`, and
  `system.data_skipping_indices` (only for a table with a declared index, because that table needs
  its own `SELECT` grant). `readDeclaredTableForms` has ClickHouse rewrite the declared text into
  the forms the catalog reports: one `DESCRIBE TABLE null({structure:String})` per entry for column
  types, defaults, and codecs, and one `formatQuerySingleLineOrNull` query for every sort key item,
  partition key, index expression, and index type. Both work with `readonly = 1` and without a
  grant on a table.
- `compareDeclaredTable` (`table_comparison.ts`) is a pure function from one entry, its forms, and
  the catalog table to refusals, notices, and statements. It compares only the fields the entry
  declares, for both values of `managed`, so no statement removes a default, a column comment, or
  a `TTL` clause. `engine_full.ts` reads the engine
  arguments, the `TTL` clause, and the `SETTINGS` clause from `system.tables.engine_full`.
  `table_retention.ts` compares a retention as a list of `{ column, keepSeconds }` rules, so
  `toIntervalHour(168)` equals `toIntervalDay(7)`.
- Each `DeclaredColumnForm` lists the declared columns its default reads (`defaultReads`).
  `column_default_reads.ts` reads them from the declared text (`defaultExpressionReads`), follows
  them through other defaults (`transitiveDefaultReads`), and orders columns by them
  (`orderedByDefaultReads`). `readDeclaredTableForms` refuses a declaration whose defaults form a
  cycle (`defaultReadCycle`), so the refusal is the same for a created and an altered table.
  `compareDeclaredTable` sends each `ADD COLUMN` after the `ADD COLUMN` of every added column the
  default reads, because ClickHouse rejects a default that reads a column the table lacks. It
  sends each `MODIFY COLUMN … DEFAULT` after those of the columns the default reads, directly or
  through the `DEFAULT`, `MATERIALIZED`, and `ALIAS` expressions the table keeps
  (`plannedDefaults`), because ClickHouse rejects a default that forms a cycle with the defaults
  the table has when the statement runs. A cycle among the defaults the table has after the plan
  is a refusal.
- The statements of a managed entry become `metadata` steps with the change kind `table`. They
  are placed before the steps of the `column`, `projection`, and `rollup` entries of the same
  physical table. For a table that the plan creates or adds a column to, those entries are checked
  and typed against the columns the table has after the steps (`typedDeclarations` reads
  `null(<columns>)` in place of the table). A `managed: false` entry of the table is compared with
  the same columns (`TableComparisonInput.pendingColumns`). The comparison refuses a declared
  column that is still missing or has another type.
- The table comment `Managed by the Noemata deployment <deployment.name>` records ownership
  (`table_owner.ts`). `CREATE TABLE` writes the comment. A managed entry for a table owned by
  another deployment is refused; `assertInstallable` throws `TableOwnershipError`, a subclass of
  `UnsupportedResourcesError`.
- `plan.releases` lists each catalog table whose owner comment names the deployment and that no
  enabled managed entry declares.
  `installer.release` clears the comment in `settle`, after the head compare-and-swap. A lost swap
  leaves the table owned. The comment is the ownership record.
- A managed entry for an existing table without an owner comment is compared as owned.
  `plan.adoptions` lists the table, and its steps start with the `MODIFY COMMENT` that writes the
  owner comment. A table whose entry is refused is not adopted.
- `PublicationResourcesOptions.adoption` (`AdoptionApproval`) names the tables a publication may
  adopt, or all of them. After `onPlan`, `prepareInstallation` calls
  `installer.assertInstallable(plan, approval)` and then `installer.assertGrants(plan)` in both
  modes. `assertInstallable` throws the refusal error for a refused declaration, then
  `TableAdoptionRequiredError` for an adoption the approval does not name. `assertGrants` throws
  `MissingResourceGrantsError` when the user lacks a grant required by the plan. The dry runs of
  `--restore-head` and `noemata resource plan` call `assertInstallable` with
  `NO_ADOPTIONS`, the approval of the installation they preview. `noemata publish` runs the
  shared `publishCommand`, which plans once with `{ all: {} }`, asks about the plan's adoptions
  unless `--adopt-tables` approves them, and publishes with `{ all: {} }` after approval. A dry
  run asks too. `noemata init` and `noemata upgrade` run publication through an `AdoptionPolicy`
  (`resource/confirm_adoption.ts`); an upgrade dry run asks too.
  It passes `{ all: {} }` for `--adopt-tables`. Otherwise it asks in a terminal and runs the
  publication again with the confirmed tables; it asks after the installation lease is released,
  so no prompt holds the lease. Deployment preparation (`noemata config`, `compose up`),
  `--restore-head`, and `resource reinstall` pass `NO_ADOPTIONS`. Server publication approves all
  adoptions when `PublishOptions.adopt_tables` is `true`; otherwise, it passes `NO_ADOPTIONS`.
- Adoption runs under the installation lease `resources/<deployment name>`, with the other steps of
  the publication. The lease does not order two deployments. When two deployments adopt one table
  at the same time, the later `MODIFY COMMENT` sets the owner.

### 4.7 `noemata publish`

`publishDraft` (`packages/cwd`) takes an install hook with the modes `install` and `plan`, which
returns a `PublicationInstallation { activate, settle, release }`.
`DeploymentHistory.publish(plan, signal, activate)` runs `activate` immediately before the head
compare-and-swap.

```
resolve project → load env → withProjectDeployment
└─ withProjectResources → publicationResources(installer, lock)
   publishDraft: planPublication → conflicts?
   ├─ no file changes: dry run → install('plan')
   │    else settle draft → install('install') → activate → settle → release
   └─ changes: validate (static, and online if asked) → dry run → install('plan')
        install('plan'): plan → retiring → report → assert installable → assert grants
        install('install'): acquire lock → plan (declarations → per table:
            discover, stable views → steps) → retiring → report
          → assert grants → install (metadata, mutations, backfills;
            async entries: metadata only)
        history.publish(plan, activate = re-point non-async stable views)
          → head CAS (lost → StaleDeploymentError, lock released)
        settle draft → take theirs → installation.settle
          (retire 7 d and release tables → converge async) → release lock
```

A lost compare-and-swap leaves installed, content-hashed objects that no head declares, and the next
publish retires them.

### 4.8 Surfaces

- **CLI.** `noemata resource plan [--revision <id>]`, `noemata resource prune [--dry-run]`,
  `noemata resource status`, and `noemata resource reinstall [--dry-run]`. The `prune`,
  `reinstall`, and `publish --restore-head` dry runs check the grants their plans require.
  Publication always installs resources, and `--adopt-tables` on `noemata init`, `noemata publish`, and
  `noemata upgrade` approves adoptions. Unsupported declarations block installation, including when frame validation is
  skipped. A dry run prints the resource steps, and the refusals, notices, adopted tables, and
  released tables of `table` entries. `noemata publish preview` and `POST /internal/deployment/preview`
  compare `table` entries in `PreviewResponse.tables`, which includes `adoptions`. Server
  publication without `adopt_tables` returns HTTP 400 when the plan requires an adoption, including in a dry run.
  `noemata test` checks resources files;
  `noemata validate` runs static checks without connecting to the backend.
  `noemata integration check` checks pack resources with the ClickHouse checks.
- **App.** `WorkspaceProvider` passes the head revision through `RevisionPin(listener)` to
  `engine.setRevision`. The server publish route (`POST /internal/deployment/publish`) installs over
  the request's connection (the `run_as` of its authentication method), answers 403 for missing grants and 409 for a held lock, and
  validates with the driver's resource checks.
- **Scheduler.** The engine subscribes to the directory and calls `dbEngine.setRevision(listingToken)`
  with `LayeredWorkingDirectory.listingToken` on each change, which needs no extra head read. The
  directory notifies inside `refresh`, before a tick lists its workflows.

### 4.9 Lifecycles and caching

| Object                           | Lifetime                                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `RevisionTableCache`             | One per `DBEngine`: the app session in a browser; the scheduler engine, a publish request's engine, or a CLI command's engine on a server |
| `ViewCompiler`                   | One per `DBEngine`; it compiles every view instance the engine reads                                                                      |
| `ViewInstanceNode`               | One per resolved page route, kept with the route's resolution, and one per workflow host frame, kept in the store's host entry            |
| Installer                        | One per CLI command or publish request                                                                                                    |
| Install lock                     | From planning until the publication is released                                                                                           |
| Ledger rows and physical objects | Persistent                                                                                                                                |
| Retired rollups and accelerators | Seven days, then dropped by `prune`                                                                                                       |

**Cached:**

- Discovered `InstalledResources`, per engine × physical table × deployment revision. `setRevision`
  with the current revision does nothing. A new revision re-reads in the background every table the
  previous revision knew, and answers from the previous revision until all re-reads settle. A failed
  read leaves the table unknown. The cache reads it again in the background when asked for it at
  least 5 s after the failure. Each consecutive failure doubles the wait, up to 5 minutes. A table
  with a rollup that is not ready is re-read in the background when asked for it at least 30 s
  after its last read or failed attempt.
- Rollup shapes during planning, keyed by declarations map, tables, and deployment database.
- The offer of a rollup declaration (`ResourceNode.rollupOffer`): one entry without a key, which
  the declaration's resource node owns and disposes. The offer's planned part is one entry
  without a key, which the offer owns and disposes with itself. It holds the plans of the
  declared measures and of the measures of the source table that no field names, each planned
  once per declaration, the stored column of each state by merge encoding and the
  definition key of its insert, and the definition keys of the declared side
  (`RollupOfferPlan.definitions`): the name of each dimension that stores an expression, keyed by
  the definition key of the expression, and the definition key of each stored conjunct, keyed by
  its structural key. Its bound is the number of declared dimensions plus the conjuncts of the
  source table's predicate and of the declaration's `where`.
- The key of a `column` declaration's stored column (`ResourceNode.columnKey`): one entry without
  a key, owned by the declaration's resource node.
- The rollup join of a view instance (`RollupTables`): keyed by view table alias, each entry
  holding the join of one discovery node, which a read under another node replaces. The bound is
  the number of view tables of the instance's view. The compiler's facts of one view instance
  (`ViewInstanceNode.engineFacts`) own it, and disposing the instance releases it. Each declaration
  of an entry keeps its variant join, and each table entry keeps its keyed predicate conjuncts.
- The stored-column specs of a view instance (`StoredColumnTables`): keyed, bounded, owned and
  released like `RollupTables`.
- The prepared statements of an instance statement (`InstanceStatement`): keyed by the route of
  each level that rollups answer, with the view instance, the compiler and the other reads of the
  entry's shape. The bound is one entry per route combination of the installed variants of the
  matched declarations and their four edge shapes, plus the raw route; a statement whose levels
  read no rollup holds one entry. The statement owns it. A compile whose reads other than its
  routes differ from an entry's replaces that entry.

**Not cached:** the names a query node references (`referencedNames` in `user_query.ts`), the
demand and the match of a level, the plan of each aggregate call a level writes, and the definition
key of each conjunct or element a match keys, which a compile builds and a prepared statement
skips. The compile's `RollupLevel` holds the plans of its calls and the keys of its expressions
until the compile ends. Their states are keyed with the definition keys of the level's
relation, which the relation node keeps as driver facts (`declaredTableKeys`). The
installer also reads the catalog, ledger, stable views, and grants on each install. Query result
caching uses the compiled SQL as its key.

### 4.10 Request sequences

**Browser frame render.** The app reads the head revision, pins it, and calls `setRevision`. `prepare`
runs one catalog query and one ledger read for the view's tables not yet read at this revision
(about 50–60 ms over the GKE port-forward), plus a `DESCRIBE` per table when needed. Each view
table reads its stored columns, each level whose sole view table has an installed rollup is
matched and routed, and the statement executes. When the pin
moves, the re-reads run in the background. Each view's next plan uses the new
results. The engine assembles again only compiles that read a rediscovered
table.

**Scheduler tick.** Refresh (which moves the engine's revision when a file changed), list, run,
prepare (cached), plan, and query.

### 4.11 Resource ownership and cost

**Ownership.** An owner identifies the resources-file entry (`<path>#<key>`) and the frame ID of
the frame of the file. `FrameStore.getFileFrame` resolves that frame. The ledger records both
fields. ClickHouse comments store the same owner on rollup target tables and `__nm_*` columns
as `{"noemata":{"declaration":…,"frame_id":…}}` (`resource_comment.ts`). The installer uses
`ALTER … MODIFY COMMENT` after rollup cutover and `ALTER … COMMENT COLUMN` for stored columns. It
updates the ledger when an existing resource's declaration or frame changes. Skip indexes and
projections have ledger owners, but ClickHouse does not store comments for them.

**Cost.** ClickHouse records rollup storage in `system.tables` (`total_bytes`, `total_rows`), stored
column size in `system.columns` (`data_compressed_bytes`), and materialized-view inserts in
`system.query_views_log` (`view_duration_ms`, `read_rows`, `written_rows`, `peak_memory_usage`,
`status`). `@core/views/database` reads those tables. The Noemata pack's `@noemata/resources` page
and `+/manage/resources` join the records by declaration.

### 4.12 Pack resources and variant grains

**Pack layout.**

- A pack ships an `acceleration.resources.json` in the folder of each base view frame whose tables
  its entries are bound to, such as `views/traces/` beside `views/traces.frame.json` in
  `@opentelemetry`. The frame's view defines the aliases named by the entries. Pages reach those
  entries through their view import chains (§4.4).
- Each entry defines one resource: one per stored column, projection, and rollup. Every entry
  ships with `enabled: false`, and each rollup entry writes its `variants` inline.
- A deployment enables individual entries in an `acceleration.resources.overrides.json` file
  beside the pack file. An override entry sets `enabled`, and a same-kind override replaces the
  fields it names, such as a rollup's `variants`.
- The resource identity is `<pack file path>#<key>`, such as
  `@frames/@opentelemetry/views/traces/acceleration.resources.json#entry_requests`.
- Each rollup stores the measures of one family of queries, such as the service header, the
  instances table, or the hosts table, and nothing else.
- Define a view scalar for each count, sum, quantile, ratio, distinct count, counter, level, or
  rate that a page reads, and name it in the query. List its name under `measures` in the rollup.
  A query that writes the aggregate call itself reads the rollup when the rollup stores the
  call's states (§4.5, rule 4), and plans the call on each compile. Define attribute picks
  (`anyIf(X, X != '')`, `argMax(X, Timestamp)`) and first/last times (`FirstAt: min(Timestamp)`)
  as view aggregate scalars too, and list them under `measures`. A name that a rollup defines
  under `as` is no scalar of the view table. A query that names such a measure reads no rollup,
  and a query that names such a dimension fails whenever it reads raw rows.
- Define each metric reading as a `counter`, `level`, or `rate` measure on the `timeseries` view
  named for its metric. Base metric views expose row scalars without aggregating `Value`.
- Do not ship skip-index entries for the measured pack queries. Indexes on stored columns pruned
  granules without reducing CPU in those queries, which filter by `ServiceName`.
- Include every Map subscript used by view scalars in the pack's stored-column entries. Users can
  query a view scalar even when no pack page selects it. Deployments should enable each table's
  stored columns as a set (§7.33).
- Filter routes by their route parameters, and list each route parameter's column as a dimension
  of the rollups that serve the route's pages. Do not add `has(mapValues(…))` to prune raw reads of
  a route that a rollup serves: a conjunct over a column no dimension stores refuses the rollup.
- A detector or page that reads a rollup with a `where` repeats each conjunct of that `where` in
  its own `WHERE`, or reads a derived table whose `where` holds it.
- A user changes a pack resource by overriding its entry in the
  `acceleration.resources.overrides.json` file beside the pack file.

**Choosing grains.** A query window is widened to the grid of its range's high-resolution bucket:
the range divided by 64, snapped to the ladder 1m, 2m, 5m, 10m, 15m, 30m, 1h, 2h, 4h, …. A chart at
low resolution uses the range divided by 12. A variant serves a query only when its grain divides
both buckets. The last three columns name the variant that serves each range under three variant
sets:

| Range | High | Low | `1m,10m,1h` | `1m,15m,1h` | `1m,5m,15m,1h` |
| ----- | ---- | --- | ----------- | ----------- | -------------- |
| 30m   | 30s  | 2m  | raw         | raw         | raw            |
| 3h    | 2m   | 15m | 1m          | 1m          | 1m             |
| 4h    | 5m   | 15m | 1m          | 1m          | 5m             |
| 12h   | 10m  | 1h  | 10m         | 1m          | 5m             |
| 24h   | 15m  | 2h  | 1m          | 15m         | 15m            |
| 2d    | 30m  | 4h  | 10m         | 15m         | 15m            |
| 7d    | 2h   | 12h | 1h          | 1h          | 1h             |

- `5m` serves every range from 4h up to where `15m` takes over. `15m` alone leaves 4h and 6h on
  `1m`, and `10m` leaves 4h, 6h, and 24h on `1m`.
- Pack rollups ship `1m` kept 7 days, `5m` 30 days, `15m` 90 days, and `1h` 400 days (decision
  28). A 1h–3h window older than 7 days reads raw rows, because only `1m` divides its 1m and 2m
  buckets.

## 6. Coexistence and isolation

- **Exporter-owned tables.** Stored columns, indexes, and projections are compatible with the
  exporter's explicit-column `INSERT`. If a future exporter schema adds a column that Noemata
  already installed, discovery matches the two by expression.
- **Worktrees.** `otel_*` tables are shared across worktrees. A resource installed from one worktree
  is visible to every stack, and each installed MV adds insert cost for all of them. Publishing
  `dev-ws` installs every resource its revision declares.
- **Naming.** Columns, indexes, and projections are named `__nm_<hash8>`, which never collides with
  `__otel_materialized_*` or ClickStack's `__hdx_materialized_*`. Rollup targets are named
  `noemata_rollup_<key>_<variant>_<path hash>__<hash8>` in the deployment database.
- **Deployments on one ClickHouse.** Each needs a distinct `deployment.name` (decision 18). An
  accelerator's name comes from its definition. Deployments with the same definition therefore use
  the same object, while only its creating deployment records ownership. That deployment's prune
  can drop the object while another deployment still reads it. Reader deployments would address
  this ownership gap (§7.22).

## 7. Follow-ups

### 7.1 Late rows below the cutover

Decision 14 accepts this data loss (2026-09-27). A row below the cutover can be missed if it
arrives more than 30 s after cutover and after its day's backfill chunk completes (§3.6). Rows that
arrive on a day that was empty when the backfill listed days are also missed. The materialized view
writes rows at or after cutover, regardless of arrival time. Raw retention determines how long the
unbackfilled days remain available. Each definition change creates a new target, cutover, and
backfill. The same exposure applies to each backfill.

The measured error (§3.6) is below 0.05% of a day's rows for a typical install and 1.5% of one day
for an install followed by a replay. It shows as missing batches of individual series, such as one
host-hour at about 3% of its value, rather than as a spread-out undercount.

Rejected:

- **Forward-only rollups.** A rollup would hold no rows before its cutover, so a 7d window over
  it is incomplete for seven days after every install and definition change.
- **Closed-day backfill after a lateness window.** A one-day window would have missed both measured
  replays.
- **Commit-order handoff** (atomic `POPULATE`, `APPEND INCREMENTAL`, a block-number cursor). None
  works on Cloud or on `Replicated` databases, and a block-number cut is not exact (§3.6).
  `APPEND INCREMENTAL` is worth rechecking on a later LTS release.

Kept in reserve, in order, if the loss becomes material:

1. **A gated MV.** The MV keeps rows at or after the cutover and rows of days listed in a
   `backfilled` table. The backfill marks a day before inserting it, so every later insert for that
   day reaches the MV. Inserts between the mark and the backfill's snapshot are counted twice, and
   none are lost (§3.6). A replicated setup needs the mark visible on every replica before the
   snapshot.
2. **An audit job** in the workflow scheduler that compares a day's row count in raw with a row count
   the rollup stores, and rebuilds a day that differs from raw into a staging table swapped in with
   `REPLACE PARTITION`, coarser tiers after their source. It also repairs failed MV inserts and the
   gated MV's double counts. It needs DDL grants for the scheduler's identity (§7.14).
3. **A dirty-day guard** in rollup reads (§4.5), `toDate(ts) IN (SELECT day FROM dirty)`, which
   reads raw for days awaiting a rebuild and prunes like a literal list.

Open: a definition change starts a new target, and `prune` drops the previous target after seven
days (decision 3), together with its history beyond raw retention. Reading the previous target as
another arm of a split read would keep that history.

### 7.2 Rate proposal coverage and source validation

A rate rollup stores the counter states described in §4.5 and requires non-null and monotonic
source guarantees. Supporting nullable
or decreasing samples in rollups requires additional states; first/last states cannot recover
every positive per-sample step.

### 7.3 `uniqExact`

`uniqExact` is refused at declaration. The packs use `uniq`, which a rollup stores, except in window
functions, counts over joined subqueries, the attribute-cardinality detectors, and `system` views.
Storing `uniqExactState` would serve an exact count; its size grows with cardinality per bucket
(§3.2).

### 7.4 `groupArray` and `groupUniqArray`

Two pack scalars use them, and a rollup refuses both.

### 7.7 Time zones and the shared time grid

Queries read time in UTC only: `Timezone` is the literal `'UTC'`, and `LevelShape` and the
time grid throw `UnsupportedTimezoneError` for any other zone. Workflow schedules take an IANA
`timezone`, which sets when calendar cadences fire and does not reach query buckets. Rollup
buckets are UTC: ClickHouse starts a day bucket at local midnight, so a 1d rollup holds UTC days,
and hour grains misalign the same way in zones with 30- or 45-minute offsets.

### 7.9 Helping users choose resources

- `noemata resource analyze` checks recorded plan demand against declared rollups and stored
  columns, modeling each declaration as installed, ready, and covering the window. It reports the
  plans each declaration can serve alongside associated execution counts
  (`packages/frames/src/shared/commands/resource_analyze_command.ts`). The command includes
  disabled declarations. `noemata resource suggest`, which would propose declarations absent from
  a resources file, is not built.
- Surface `CompileResources.uses` (rollup read, skipped rollups with their refusals, stored-column
  reads) in the panel inspector and in statement telemetry.
- Plan output with estimated rows per bucket and the frames and workflows that would read each
  rollup, and usage counts per rollup for prune decisions.
- Frame-node statement tags include the plan digest, root route and frame, view host,
  rendered document, and engine node path. Workflow statement tags include the workflow ref. The `noemata_queries` table in
  `@noemata/views/clickhouse_cost` exposes these fields, so queries can group statement cost by
  plan, page, or workflow.

### 7.10 Resources for the other packs

Every pack with OTel tables ships resources files (§4.12). `@clickhouse` reads `system` tables
and ships none. The storage cost and the read benefit of the entries outside
`@opentelemetry/services` are not measured.

### 7.11 Shared accelerators

An accelerator two deployments declare on one table has one name, and only the deployment that
created it records it (§6). Its prune drops the accelerator when it stops declaring it, and the
other deployment's queries then read a dropped column until its next revision. Reader deployments
(§7.22) remove the case: only the owner deployment declares accelerators on a database.

### 7.12 Alerting on MV failures

An MV's query that fails on a row fails the insert of its block (§3.2). The installer's probe catches
a query that fails on recent source rows. The collectors Noemata configures send
`materialized_views_ignore_errors = 1` (#1649), which covers every MV on the tables they write,
rollups and others such as the trace-ID index view. An MV that fails on a later block skips the
whole block: the source keeps its rows, and the MV's target misses all of them. The insert reports
success in `system.query_log`, so the ClickHouse pack's `query_error_rate` does not see it.
`system.query_views_log` records each skipped block (`status = 'ExceptionWhileProcessing'`,
`exception_code`, `exception`, `read_rows`); `system.errors` and `system.error_log` count only the
error name.

TODO: alert on these failures in the ClickHouse pack.

- A view over `system.query_views_log` with, per MV and window, the failed blocks, the skipped rows
  (`read_rows` of failed blocks), all rows read, and an example exception.
- A fault detection that fires on any failed block, every five minutes like the pack's other fault
  rules. Every failed block is a permanent gap in the MV's target, so a rate threshold would hide
  real losses.
- The share of skipped rows among rows read as the severity and in the alert text.
- For a rollup MV, the declaration from the ledger (`materialized_view` in the shape) in the alert,
  so the operator can find the resources file.

### 7.13 Async convergence

`async` steps run during publication. Publication waits for them. A failed or interrupted step
resumes on the next publish. No background process continues the step.

Publication could return once the revision is live. The server instance that holds the namespace
lock would finish backfills, mutations, and stable-view swaps in the background and resume
unfinished work after a restart. The CLI would keep a foreground mode.

### 7.14 DDL principal for server-side publish

The server-side publish runs DDL over the request's connection: as the signed-in user with
`run_as: user`, and as the instance identity with `run_as: instance`. Whether a
dedicated, operator-configured DDL account is needed is open. It depends on the connectors and
secrets work.

### 7.15 Untested deployments

`fs.remote` deployments, shared instances, and `ReplicatedMergeTree` or cluster setups are not
validated. The installer and ledger are tested on single-node ClickHouse and on chDB. `ON CLUSTER`
DDL is not atomic across hosts (§3.3).

### 7.16 ClickHouse vocabulary in neutral contracts

Inline TODOs mark where ClickHouse terms reach the neutral contracts: `RollupState` names
`uniqCombined` and `quantileDD`, index kinds are ClickHouse skip-index types, and `projection` is a
ClickHouse term. The Doris and DuckDB `supports` mappings are not written. Doris cannot `ALTER`-add
a generated column and needs `VARIANT` paths or async MVs. DuckDB has virtual columns only and no
MVs, so its rollups would be tables refreshed by the workflow scheduler.

### 7.17 Telemetry

Resource ownership, storage, and insert cost are recorded (§4.11). Remaining work:

- **Publish and installation.** Add spans for each publish, table, step, and backfill chunk. Add
  duration histograms for steps and backfills. `noemata publish` does not export telemetry. A CLI
  publish would need an OTLP exporter connected to the project's collector.
- **Recommendations.** Add a view and workflow that group statements reading raw tables by table,
  grouping keys, and aggregates. Weight each group by rows scanned, then suggest rollup declarations.
  This requires the normal form of every aggregating level on its span. Normalize every level before
  adding that data. Reduce planning cost first.
- **Stored-column install cost.** Add `MATERIALIZE COLUMN` mutation data from `system.mutations` and
  `system.part_log` to the resources view.

### 7.18 Persisted discovery

Optional: persist discovered resources per revision in IndexedDB, so a warm browser load skips the
catalog round trip.

### 7.19 Materializations that join

Out of scope for now. A ClickHouse incremental MV fires only on inserts into its left-most table and
reads the right side at insert time, so a right-side row that arrives later is never joined. A
joining materialization would need a refreshable MV or a verified small right side. It waits for view tables expressed as queries (`query-vocabulary.md`
§3.3) to supply its query shape.

### 7.20 Deferred from the first design

- Cost attribution: add the declaration (`<path>#<key>`) to the installer's log comment, and report
  per rollup the rows its MV wrote (`system.query_views_log`) and the target's size
  (`system.parts`).
- A warning when a rollup's retention exceeds its source's TTL (§7.28).
- A rollback command that publishes an earlier revision's tree as the next revision.
- Estimates before applying: `EXPLAIN ESTIMATE` per backfill chunk, and the bytes of the parts a
  `MATERIALIZE` rewrites.
- A per-object retire window.
- A whole-map `keyValuePairs` text index resource once the live deployment runs 26.9 (§3.1).

### 7.22 Reader deployments

Not built. A deployment that reads another deployment's resources (decision 21) uses the owner's
`deployment.name`. A reader mode must prevent installation and pruning while requiring an owner
installation for every declared resource before publication. Discovery reads the owner's ledger
and `noemata_rollup_*` targets. The owner must use
`fs.remote`. Readers need `SELECT` on the owner's file-store tables.
Readers cannot declare rollups of their own.

### 7.23 Series identity for cumulative measures

No validation exists for this condition yet. Cumulative counters and distributions calculate
increases within an accumulation epoch. Raw queries partition samples by `timeseries.identity` and
`accumulation_start`. A query over a rollup's stable view chains stored rows by the same key. The
identity must include every attribute that distinguishes one series from another. An incomplete
identity combines samples from different series. Raw queries and queries over the stable view can
then return different incorrect values.

For example, two hosts count requests with the same accumulation start. `web-1` reads 100 at 0 s and
160 at 60 s. `web-2` reads 5000 at 30 s and 5040 at 90 s. The true increase is 100. If the identity
omits the host, a raw query sees 100, 5000, 160, and 5040. It sums the positive jumps between those
samples to 9,780. The rollup stores each host in a separate row within a bucket. A query over the
stable view that chains rows by the incomplete identity chains `web-2` after `web-1` and returns
4,940. This mismatch affects a child view that removes
the host from its inherited identity. It also affects a declaring view whose identity omits the
host. Different `accumulation_start` values stay in separate partitions. An omitted attribute with
one value per series does not combine distinct series.

#### Proposed follow-up

- Add a `validate` check that flags a cumulative value falling between consecutive
  samples within one epoch. Interleaved series can cause a decrease from 5000 to 160. A counter
  reset without a new accumulation start can cause one too.
- Document the identity requirement in `packages/docs/content/docs/frames/measures.md`: the identity must name every
  attribute that distinguishes one series from another.

Requiring a view's identity to equal the declared rollup identity would reject a correct child view
when the omitted attribute has one value per series, and would still allow a declaring view whose
identity omits an attribute.

### 7.26 Parsing generated SQL once

Two `TODO(parse-once)` sites parse SQL text that Noemata generated. `clickhouse_discover.ts`
parses the ledger's recorded definitions on each discovery, and `canonical_rules.ts` parses rule
fragments. The measure planner (`rollup_measure_plan.ts`) returns its inserts and states as
query nodes. It composes ClickHouse syntax trees from parsed SQL templates and converts each
finished expression once, so the shape and the stored states parse no planner output.

### 7.28 Source retention and source-table management

A `retention` kind would set how long source rows are kept per table and per group, such as traces
of `checkout` for 30 days and logs of `cart` for 7 days. The host frame's scope selects the rows. A
row is kept for the longest `keep` value among the matching entries.

Source retention depends on Noemata managing the DDL of the tables it reads: retention,
partitioning, and sort keys, chosen for the frames and resources that use each table. A deployment
can keep tables managed elsewhere, and Noemata then reports the changes it would make. Constraints:

- The ClickHouse exporter writes one `ttl` per exporter instance into `CREATE TABLE IF NOT EXISTS`
  and never alters an existing table. With `create_schema: false`, the exporter only inserts rows
  and uses explicit column lists.
- A partition key cannot be changed with `ALTER`.
- Per-group retention expires whole parts only when the partition key separates the groups.
  Otherwise expiry rewrites parts (`clickhouse-observability-revamp.md`).

### 7.29 Explicit resource ids

An entry's `id` would identify the resource independently of its file and key. A file could then
move or be renamed without replacing its objects (decision 24). Workflows use the same field.

### 7.30 Cascades that survive a rebuild of their source

A cascaded variant could hash the finer variant's definition instead of its hash. Rebuilding the
finer variant would then keep the coarser variant's history. The coarser variant's materialized
view must move to the new finer target without counting the finer variant's backfill twice, which
needs its own cutover step.

### 7.31 Removal of workflow materialization

Done: #2570 removed workflow materialization after the packs' detectors moved to rollups (§7.10).

### 7.32 Cumulative counters without an accumulation start

A rollup refuses a cumulative `counter` on a table that declares no `accumulation_start`
(`planCounter`): a fall of the value inside a bucket could not be told from a rise. The gauge tables
declare none, so a count that a receiver reports as a gauge reads raw rows. The pack case is
`k8s.container.restarts` (`ContainerRestarts` on `k8s_container_status`), read by the restart
tables, the namespace restart trend, and `pod_crash_looping`. Not built.

The raw read of such a counter adds the positive steps between consecutive samples of a series and
has no term for a series that starts inside the window.

**Option 1: two levels in the pack.** No engine change. The view declares two `level` measures over
the metric, `reduce: max` and `reduce: min`, both `combine: sum`, and defines the restart count as
their difference. A rollup stores both today.

- For a value that never falls within a series, the difference equals the raw counter over the
  window: the sum of the steps is the last value minus the first.
- A per-bucket chart differs. The difference inside each bucket leaves out the step between the last
  sample of one bucket and the first sample of the next, where the counter credits that step to the
  later bucket. The buckets of the chart then add up to less than the window total.
- A series whose value falls returns the spread between its highest and lowest value, which is not
  an increase.

Use it for window totals (tables, detectors). Keep the counter for the trend chart, which reads raw
rows.

**Option 2: store the counter without an epoch.** The rollup stores the same four columns as §7.2
describes per series and bucket, partitioned by series identity.
The read chains each row to the preceding row's last sample and adds the positive steps. Per-bucket
charts are correct, because the chain crosses bucket edges.

- The stored states read one fall inside a bucket (§7.2). A bucket with several falls can differ
  from the raw read.
- To keep them equal, the measure states that the value never falls within a series, for example
  `counter: { …, resets: 'none' }`, and the rollup stores only such a counter. Without the
  statement the counter stays refused. `validate` can check the statement against live
  data with the query §7.23 proposes: a value that falls between consecutive samples of one series.
- A table that inherits an `accumulation_start` through `extend` keeps it. A view that needs the
  epoch-free read on such a table needs a way to state that it has none.

**Recommendation.** Option 2, built with §7.2: the stored columns, the chain, and the series
dimensions are the same, and the trend chart stays correct. Option 1 is a pack change that serves
the detector and the tables before then.

### 7.33 Stored columns as a set

A stored column helps a query only when every Map subscript the query reads is stored, because one
remaining subscript reads and parses the whole map. Measured on a copy of live `otel_logs`: a query
that reads seven attributes took 1,061 ms with none stored, 78 ms with all seven, and 1,233 to
1,324 ms with any single one. An entry defines one resource and has its own `enabled` (§4.12), so a
deployment that enables some of a pack's column entries can end up slower than before. Enabling a
table's set takes one override line per column: 49 for `traces` in `@opentelemetry/services`. Not
built.

- **A file-level switch.** A resources file takes a top-level `enabled` that applies to every entry
  without its own. Each column stays its own entry, so the ledger, ownership, and pruning stay per
  column.
- **A check.** Planning warns when a level reads a stored column and a subscript of the same map
  that no column stores, and names the missing keys. `CompileResources.uses` records each
  stored-column read.

### 7.34 Routing open points

- `pack_routing_survey.test.ts` pins, for every shipped threshold, changes and burn rate detector,
  the rollup each compile reads, or the refusal of the closest rollup, with every pack rollup
  modeled as installed. `changes_pack_routing.test.ts` and `burn_rate_pack_routing.test.ts`
  declare a rollup of each detector's names and require the detector to read it, and
  `pack_rollup_edges.test.ts` reads the declared measures of every pack rollup by name at every
  edge shape of the window.

- The raw-edge arm applies the match's conjuncts in the select over its grouped rows
  (`ClickHouseRollupRawRows`). Whether ClickHouse pushes them below the grouping is not measured.
- A route key is the index of the chosen candidate in discovery order, so a rediscovery that
  reorders the installed rollups changes the key of the same route.
- A level whose select has a `WITH` is refused as `relation`, and a dotted subcolumn read is
  refused by the demand.

### 7.35 Matching inline expressions

Routing and stored-column substitution match names by name and structure (decision 5). An
aggregate call that a query writes itself matches the stored states by definition key (§4.5,
rule 4). A `WHERE` conjunct or a `GROUP BY` element whose names fail reads the dimension of its
definition key, or is dropped when it has a stored conjunct's key (§4.5, **Replaced forms**). The
match keys whole conjuncts and elements only, on the failure path, without a normal form of the
level. These levels read raw rows:

- A conditional aggregate whose condition reads a column that no dimension stores, such as
  `countIf(Duration > 100)` beside a stored `count()` (`measure`).
- An expression that a dimension defines inside a larger conjunct or element, or in a select item
  that no `GROUP BY` element reads, such as `WHERE DurationMs >= 2000 OR IsRetry` beside
  `{ as: { LongWait: "DurationMs >= 2000" } }` (`dimension`).
- A comparison whose operands the comparison form does not reorder, such as `1000 < Duration`
  beside a dimension `Duration > 1000`, and a grouping-sets key (`dimension`).
- A conjunct or element that reads an output alias, such as `GROUP BY Pod` beside
  `upper(Pod) AS Pod` (`dimension`).
- `min` or `max` over a conversion of the timestamp, such as `min(_ts)` or
  `max(toDate(Timestamp, 'UTC'))`, which the stored `min` and `max` of the timestamp could answer
  (`measure`).
- A level whose `WHERE` holds a subquery, and a level that reads a scalar defined under a rollup's
  `as` that its view table does not define with the same expression.
- A page filter value against a stored `where`: the filter compiles its value to a placeholder,
  so a level with a page filter on `Host` reads a rollup whose `where` is `Host = 'a'` only when
  `Host` is a dimension (`filter_value_routing.test.ts`).
- A page filter over a physical column that the definition of a dimension reads, such as a page
  filter on `StatusCode` beside an `IsError` dimension (`inline_expression`).
- A declared column expression that a query level writes under a name qualified by the table
  alias, inside a lambda or a subquery, or beside an unaliased select item that writes the same
  expression, reads the source column (§4.4).
- Grouping sets of which one rollup stores some sets only.
