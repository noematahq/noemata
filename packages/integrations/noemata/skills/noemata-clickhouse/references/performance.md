# Query performance

Measure first ([benchmarking.md](benchmarking.md)), then fix with a **query
change**; reach for DDL only when the data layout itself is the bottleneck
(last section). Measure again after.

## Where the time goes

The usual dominant costs, roughly in order:

1. **The scan, driven by PK layout.** `otel_logs` is time-bucket-first
   (`toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp`), so a filter on
   a service that is sparse relative to the table cannot prune — always bound
   `Timestamp` tightly. `otel_metrics_*` are ServiceName-first and prune
   instantly; `otel_traces` is `(ServiceName, SpanName, toDateTime(Timestamp))`.
   A recency sort (`ORDER BY Timestamp DESC`) is not PK-aligned on traces/logs
   and forces a full-window sort.
2. **The Map-lookup tax.** Reading one key decompresses the whole `Map`
   column; cost ≈ granules scanned × distinct map keys referenced (a 10-key
   table query measured 18× the bytes of its 2-key skeleton). Levers:
   prefilter on a cheap native column before touching the map, reference fewer
   distinct keys, promote a hot dimension to a native column (DDL). The
   compiler reads an installed `MATERIALIZED` column over `m['k']` in place of
   the subscript in a view table's scalars, `where` and aggregates, so read the
   key through a view scalar. A subscript a query writes itself reads the map,
   and ClickHouse does not substitute the column. A direct, non-clustered
   query against `system.metric_log` reads only the
   requested bucket of its bucketed `metrics` map. Queries through
   `merge(…)`, `system.all_<log>`, or `clusterAllReplicas(…)` read the whole
   map.
3. **A wide selector or `SELECT *` over a wide table is analysis cost, not scan
   cost** — `max_execution_time` does not bound it, and ClickHouse pays it
   before pruning columns. On 26.10, `COLUMNS('^(ProfileEvent_|CurrentMetric_)')`
   over the bucketed `system.metric_log` (about 2,000 `ALIAS` columns) took
   1.06 s of analysis per statement where an exact-name selector took 22 ms.
   At pack widths (≤32 columns) the cost is unmeasurable. Over a wide table,
   project explicit columns.

## Pruning rules

- **A hot equality filter must use the raw indexed expression.** Wrapping the
  column in `coalesce`/`nullif`/`if`/`toString` hides it from skip indexes →
  full scan (a coalesce-wrapped session filter measured 32× the rows). Keep
  wrapped forms for display scalars only; for dual-key attributes, `OR` two
  raw equalities (the index prunes either branch) — and prefer normalizing the
  vocabulary at collector ingest so scoping scalars return to single raw keys.
  A view table's `where` binds a name to a same-named scalar before the
  physical column, and a derived table cannot redefine an inherited scalar, so
  never name a fallback scalar after the column it wraps: give it its own name
  (`@opentelemetry/views/logs` keeps `EventName` as the column and exposes the
  `LogAttributes['event.name']` fallback as `EventLabel`), and filter streams
  on the column.
- `startsWith(col, 'x')` on a leading-PK column prunes like `=` (prefix
  range). `!= ''` can never use an index — harmless beside a scoping predicate
  that prunes.
- **Bound a microsecond-epoch `UInt64` time column via
  `toDateTime(intDiv(col, 1000000))`** — `fromUnixTimestamp64Micro(col)` does
  not prune (measured 22× the rows).
- **Equality on a bare map subscript uses the map bloom indexes.**
  `M['k'] = 'v'` can use both the `mapKeys` and `mapValues` indexes.
  `has(mapValues(M), 'v')` can use the `mapValues` index. Wrapping a subscript
  in an expression prevents pruning; `coalesce(nullif(M['a'], ''), M['b']) =
'v'` uses neither index. On a day of `otel_metrics_gauge`, the bare subscript
  predicate reduced the scan from 5,331 granules to 6.
  - Define a scalar as a bare subscript when every row carries the key.
  - When a route param's column needs the fallback, install a stored column
    or a rollup with the scalar as a dimension (the pack's resources files).
    `"scope": { "where": "has(mapValues(ResourceAttributes), {Name:String})" }`
    on the routed frame prunes raw reads without a resource, and is true for
    every non-empty value the fallback returns, but no rollup serves a query
    that carries it: the condition reads a column no dimension stores.
  - Prefer `has(mapValues(M), v)` to an OR of the subscripts the fallback
    reads (`M['a'] = v OR M['b'] = v`). Both prune the same granules. The OR
    form reads fewer bytes but costs more CPU because each subscript looks up
    a key for every row.
  - On `otel_logs` the map indexes are `text` indexes, and either predicate
    also rules out the projection (below).
  - A stored column of a map key has no index unless its `column` entry
    declares `index`. A view table with an enabled `column` entry for
    `M['k']` compiles `M['k'] = v` to the stored column, so the map indexes
    do not prune that predicate: 490 of 490 granules against 2 for the
    subscript on a synthetic `otel_logs`, and 9 with
    `index: "bloom_filter"` on the entry. Of the eight `logs_*` entries that
    `@opentelemetry/views/logs` ships enabled, `logs_k8s_namespace_name` and
    `logs_k8s_pod_name` declare that index when `collect.schema` names
    `noemata`, and no entry declares one when it names `collector`. To prune by
    another key, or on a table the collector owns, set
    `index: "bloom_filter"` on the entry in an override.
- **`mapContains` uses the map-key bloom index.** Value predicates such as
  `!= ''` and `LIKE` do not prune by themselves. For a rare key, combine the
  value predicate with `mapContains`; this reduced scanned rows 22–39× on
  db/messaging-call scans. A key present in every row adds no pruning. A key
  absent from the data returns no rows and can signal a semantic-convention
  mismatch. Check that the key exists and is rare with
  `arrayJoin(mapKeys(…))` over a short window. Put `mapContains` in the view
  scalar, stream `where`, or route `scope.where` so every panel can use it.
- **A multi-metric query must name its metrics in the `WHERE`.** A per-entity
  fan-out (`argMaxIf(Value, TimeUnix, MetricName = 'a')`, …) scoped only by an
  entity attribute prunes nothing — every `MetricName` inside an aggregate
  condition must also appear in `WHERE MetricName IN (…)` (measured 17×
  faster, byte-identical). Keep one listed metric that carries any
  sibling-entity count columns, from the same receiver. And **pin
  `ServiceName`** — it leads the metrics PK, including the literal
  `ServiceName = ''` for receiver-emitted infra metrics; keep the pin at the
  panel level, not baked into a stream. Don't bother tightening predicates
  that already prune (`LIKE` → `IN` on a pinned scan is a no-op).
- **An expression-bound `where` resolving to `''` drops the clause** — a
  control offering "All" beside filtered choices makes that branch the most
  expensive one. Give the unfiltered branch a predicate that still prunes, or
  bound its window.
- **An expression-bound plot channel changes the GROUP BY grain**, not just
  the SELECT — each breakdown choice is its own query, and a high-cardinality
  option can read orders of magnitude more than the default it was authored
  against. Size the control by its worst option.

## The window

- `settings.default_timerange` inherits down the route chain, nearest wins —
  the shallowest frame that declares it sets the default scan width for every
  route beneath that declares nothing. Profile at the window a route actually
  resolves (`noemata run` reports it).
- **A time predicate makes a `LIMIT`ed distinct lookup read _more_, not less.**
  `SELECT DISTINCT … LIMIT 100` with no window stops at the first granules that
  yield 100 values; bounded, it has to reach the window and scan it — measured
  at ~3x the bytes for the same param lookups. Bound it anyway when the answer
  must reflect the window, but give it a budget: under a short
  `max_execution_time` with `timeout_overflow_mode = 'break'` a truncated read
  returns no rows, which is indistinguishable from "this column is empty here".
- **Use the partition expression for a day listing.** On a table partitioned
  by `toDate(Timestamp)`, filter and group by that expression. It returns a
  date in the column's time zone; `session_timezone` does not apply to a column
  with its own time zone. `toDate(Timestamp, 'UTC')` and raw `Timestamp` bounds
  scan rows. To list UTC days, expand each date's `min(Timestamp)` through
  `max(Timestamp)` in UTC. A date spans at most two UTC days, so this returns
  exactly the days containing rows. On live `otel_traces` over 30 days on
  2026-11-23, the partition listing read 89 rows in 37 ms and returned the
  same 26 days as UTC grouping, which read 76M rows in 1.9 s.
- **Anything rendered outside a frame gets no time predicate at all** — what
  `@expr/unbound_query` does deliberately, and what a notebook cell with no
  frame in its route chain does accidentally (pin it with the cell's `frame=`
  attribute).
- **A subquery in a view's `where` is a different relation — the timerange
  never folds into it.** An attribution subquery (`SessionId IN (SELECT …)`)
  is unbounded and rides every query of the view. Bound it with
  `_time_start` / `_time_end` (window bounds, epoch ms, emitted as top-level
  `WITH` scalars over `Int64` query parameters that resolve inside subqueries
  and prune like constants):

  ```sql
  Timestamp >= fromUnixTimestamp64Milli(_time_start) - INTERVAL 12 HOUR
  AND Timestamp < fromUnixTimestamp64Milli(_time_end)
  ```

  Widen the bound rather than matching the window. An exact bound misses
  entities defined before it, and widening is nearly free. ClickHouse evaluates
  a plain CTE body at each reference, including at each step of a recursive
  query that reads it. With `enable_materialized_cte = 1`,
  `WITH name AS MATERIALIZED (…)` evaluates the body once per statement. Noemata
  sends this setting with data queries. In one 24 h process-tree query, a
  materialized identity CTE reduced rows read from 129M to 11M. ClickHouse 26.8
  rejects `MATERIALIZED` inside `WITH RECURSIVE` (26.10 accepts it); to support
  26.8, declare the materialized CTE in an outer `WITH` and recurse in a
  subquery.

- **A workflow source reads history through `timerange.transform.window`, not
  `expand`.** `expand` grows both ends, so the source reads rows after the
  occurrence end, and `_time_start`/`_time_end` follow the grown window. A
  recent period measured back from `_time_end` then lies in the future: a
  24-hour `expand` left every live `close_wait_growth` reading at 0. `window`
  ends at the occurrence end.

## Projections

A normal projection re-sorts the same rows under a second key — the fix for a
scan the base PK can't prune (a sparse-service log scan measured 6.5× fewer
rows). The catch is eligibility, verified per query with `EXPLAIN indexes=1`
(`ReadFromMergeTree (proj_…)`) or `system.query_log.projections`:

- **A `WHERE` over a column a `text` index covers disqualifies the projection**
  (`otel_logs`: the attribute maps, `lower(Body)`, `TraceId`; list them with
  `SELECT expr FROM system.data_skipping_indices WHERE type = 'text'`).
  ClickHouse 26 reads such a predicate from the index before it chooses the
  read target (`query_plan_direct_read_from_text_index`), and a projection
  has no index columns — measured 18 → 578 granules on a service-scoped scan.
  The same predicate inside an `-If` filter, `SELECT` or `GROUP BY` keeps the
  projection, and so does a `WHERE` over a plain or bloom-filter-indexed
  column. `HAVING` on a map-derived key and an outer `WHERE` around the
  aggregation disqualify it too (predicate pushdown folds it back in; a
  window function between the aggregate and the filter blocks the pushdown,
  and `SETTINGS query_plan_filter_push_down=0` does the same for diagnosis).
  For a map predicate that does not search text, disable direct reads only when
  the query also filters the projection's leading key (`ServiceName` for
  `proj_service_time`). Set
  `"settings": { "clickhouse": { "query_plan_direct_read_from_text_index": 0 } }`
  to restore the projection (one `LogAttributes[…] != ''` query read 13× fewer
  rows). The projection does not prune rows without a filter on its leading
  key. In that case, the setting only removes the text index's pruning of the
  map predicate. A `hasToken(lower(Body), …)` search without direct reads scans each granule
  in the time window.
- **The usual accidental killer is an existence guard on the grouping key**
  (`AND SessionId != ''` beside `GROUP BY SessionId`) that the stream's scope
  predicate already guarantees — measured 2.6× the rows to exclude zero of
  them. Check the guard's real selectivity before keeping it.
- **Prefer a native scoping column** (e.g. `ScopeName`) so the `WHERE` never
  touches the map and rows are pre-filtered before any map column
  decompresses. The same holds for a native condition inside an aggregate:
  `countIf(IsEntrySpan)` beside `WHERE ResourceAttributes[…] != ''` decompresses
  the map for every row, while `WHERE IsEntrySpan AND …` with `count()` reads
  it only for matching rows — measured 57 s → 23 s over 7d of spans. Move it
  into `WHERE` whenever the non-matching rows don't need to appear in the result.
- `SETTINGS force_optimize_projection_name='p'` throws when the projection
  can't serve the query — the quickest eligibility test;
  `preferred_optimize_projection_name` is the production-safe variant.
- **A keyed re-fetch (`WHERE key IN (…page of ids…)`) does not prune a fact
  table like a point lookup**, and a map-subscript key also forfeits the
  projection — "fetch details for visible rows only" can be slower than one
  whole-window aggregation. Measure both shapes. On a table sorted by time,
  pair the key with the row timestamp:
  `(key, time) IN (SELECT key, last_seen FROM visible)`. The timestamp narrows
  the scan; one `system.query_log` text lookup read about 150× fewer bytes with
  the pair.

## Query-change levers

- **One representative value: bound the row, don't aggregate the column.**
  `ORDER BY <PK time> DESC LIMIT 1` stops early via read-in-order;
  `argMax(text_col, t)` / `any(text_col)` decompress the whole column
  (measured 33× the bytes). Per group there is no cheap form — every variant
  reads the same bytes; drop the sample or accept the read.
- **Normalize a grouping key outside the aggregate once the scan is big.** A
  function in the `GROUP BY` runs per row; grouping by the raw key and
  normalizing in an outer layer runs it once per distinct value (measured
  +197% inline at 5.7M distinct keys; at ~1M rows the difference was ±8% with
  inconsistent direction — below a few million rows it isn't worth the
  rewrite). The cost is memory: the intermediate aggregate keys on raw
  values.
- **Collapse panel fan-out**: consolidate a tab's KPIs into one
  `@block/context` `extend` query with `countIf`/`sumIf` so N panels share one
  scan.
- **A total beside per-group rows is `WITH ROLLUP`, not a second query** —
  same scan, one more group, and the only cheap way to get an _exact_
  whole-set quantile beside per-group ones (aggregate states merge; averaging
  per-group p95s is a different number). When panels group the same source
  by unrelated dimensions (a total, a ranking by workflow, a breakdown by
  cause), run one `GROUP BY GROUPING SETS` query with a `{ "grouping": {} }`
  label in a `@block/context` `extend`, and read each set with
  `@expr/grouping_set`. Over `workflow_runs` for 24 h, that one statement used
  319 ms of CPU where three separate statements used 699 ms. Every set
  computes every aggregate, and a set cannot have its own `where`; give a set
  that counts only some rows its own `-If` aggregate.
- **Know what a paired (comparison window) query costs.**
  `@expr/paired_query` with a `timerange` background and a `resolution` runs
  up to four scans. `resolution: "none"` halves it when a chart nearby already
  shows the trend. The zero-extra-scan form: hoist one current/previous rollup
  into context, then pair over that external table with a `background.select`
  — or join the two materialized results and
  `CAST((cur.X, prev.X), 'Tuple(foreground …, background …)')`, which
  `@block/stat` reads as a pair. Output aliases collide with same-named view
  scalars even over an external table — fresh names.
- **Compose, don't evaluate.** A tagged `{ "query": … }` `from` (bare tag, no
  `@expr/` prefix) composes as a sub-query — `ORDER BY`/`LIMIT`/`count()` push
  into one statement. A prefixed `@expr/query` `from` is evaluated first and
  the whole result ships back as an external table. Tag **every** level of a
  nested `from`/`cte` chain (an evaluated inner level re-materializes and can
  overflow the request body — HTTP 413); keep `@expr/…` only on the outermost
  query feeding a materializing consumer (`@block/plot`/`stat`/`session`,
  `@expr/map`/`unnest`, a context `extend`).
- **A table whose `from` is a tagged query or a view-table name runs one
  statement per page** (`ORDER BY … LIMIT page_size + 1 OFFSET page *
page_size`, no count query). The sort keeps `OFFSET + LIMIT` rows, so a deep
  page costs more than the first: over 24 h of raw `otel_logs`, offset 10,000
  used 2–3× the CPU and 6× the memory of offset 0. Narrow the window or filter
  instead of paging deep. A materialized `@expr/query` `from` pays the full
  query once and pages in memory, which also gives the control its total; use
  it for a bounded result (≤ a few hundred rows). `visible`-bounded defers
  favour pagination over scroll: a small page bounds every defer's key set
  where scroll balloons them.
- **Sibling streams of one physical table interleave in the same granules —
  per-stream scans do not read less** (two per-metric scans ≈ 2× one union
  scan). Measures whose definition carries its own discriminator
  (`sumIf(Value, MetricName = …)`) belong on the parent/union table; never
  join sibling streams to combine measures (a 6-way split measured 5.6× one
  scan). A union measure inherited by a _sibling_ stream is silently zero —
  its `where` excludes the rows the measure sums. For genuinely different
  source tables, compose one statement: chain single-row aggregate legs with
  `cross_join` (ungrouped aggregates return exactly one row).
- **Skeleton main query + visible-bounded defers** over a map-heavy source:
  give the table's `from` the minimal key set and ride display columns on
  `defer` entries bounded `key IN (SELECT key FROM visible)`. When absent
  detail rows need per-row fallbacks, root the defer at the injected
  `visible` table and LEFT JOIN the detail leg on — an `IN`-bounded defer
  drops those rows instead of defaulting them.
- **Make the small set the hash-table build side of a self-join** — a callers
  panel flipped from child→parent to parent→child, with the probe side also
  restricted to entry spans (more correct as well as cheaper), measured 8×
  less wall and 20× less memory. Check which side ClickHouse builds from
  before accepting a heavy join.
- **Hash-sampling (`cityHash64(id) % {n} = 0`) never reduces the scan** — it
  is evaluated after the read. Use it to bound a join or aggregation state,
  never to make a scan affordable.
- **Rank a change by its statistical signal, not its size.** A per-group
  delta over counts is noise-dominated for small groups; a two-proportion
  z-test costs nothing once both windows are grouped and self-scales —
  `nullif` every denominator so an absent window reads NULL rather than
  ranking.
- **A `WITH` alias is textually inlined at every reference** — planning cost
  scales with how many times the SQL names it, not with the DAG (execution
  dedupes). Bind a repeated subexpression once with a single-element
  `arrayMap`: `arrayMap(x -> <uses x>, [<expr>])[1]` is ClickHouse's "let",
  and lambdas nest. Measured: parity with a hand-minimized query where the
  naive form was 1.8× slower. Generated SQL is where this bites — a compiler
  emitting the same subexpression per output column pays per reference.
- **Don't defeat scalar pruning.** The compiler emits only the view scalars a
  query references — but `SELECT *` / `COLUMNS(…)` read columns by name at
  runtime, so it must emit every scalar. Project explicit columns.
- **Source a pure label read from the cheapest family that carries the
  label** — e.g. a per-state metric emits one row per entity per state where
  a plain gauge emits one (measured 2.4×). Confirm the label sets match
  first.
- **A wide view is not a per-load cost.** Schema lookups behind filter
  affordances run once per physical table, shared across aliases and frames.
  Don't split a frame or narrow imports to cut schema round trips — fix the
  frame's own queries (`noemata run` shows them).

## Queries a rollup can serve

A `rollup` resource answers grouped queries from pre-aggregated rows. Packs
ship rollups disabled; deployments enable them. A query level reads a rollup
only when it names what the rollup stores or writes aggregates whose states
the rollup stores:

- **List every aggregate a query reads or writes.** Define each count, sum,
  quantile, ratio, distinct count, attribute pick (`anyIf(X, X != '')`),
  first/last time (`min(Timestamp)`), counter, level or rate as a named
  scalar or measure on the view table and list the name under `measures`. A
  query that names the measure reads it. A query that writes the aggregate
  itself, such as `count() AS n` or `countIf(IsError) AS errors`, reads the
  states the rollup stores for a listed aggregate of the same definition:
  `countIf(IsError)` reads a listed `countIf(StatusCode = 'Error')` when
  `IsError` is `StatusCode = 'Error'`. A conditional aggregate such as
  `countIf(Status = 'failed')` also reads a listed `count()` when `Status` is
  a dimension or a scalar of dimensions. A view aggregate scalar that no
  rollup field names, such as `Failures: countIf(IsError)`, reads the rollup
  by the same rules. Other written aggregates whose states the rollup does
  not store read raw rows: `countIf(Duration > 100)` without a `Duration`
  dimension, `min(_ts)` beside a listed `min(Timestamp)`, `uniqExact` and
  `quantileExact`. A select item
  that writes an aggregate needs an alias. A measure the rollup does not list
  is still served when the rollup stores its states, such as a cumulative
  rate over a listed counter, and so is a scalar over listed measures, such
  as `MemUsedBytes / nullif(MemBytes, 0)`.
- **Don't put fields under a rollup's `as` that queries name.** A query reads
  a name under `as` only through a view scalar of the same name and
  expression, such as a derived table's `EditLanguage: Attributes['language']`.
  Define the scalar on the view and list it. An `as` dimension does serve a
  whole `WHERE` condition or `GROUP BY` expression with its definition:
  `WHERE DurationMs >= 2000` reads `{ "as": { "LongWait": "DurationMs >= 2000" } }`.
- **Group and filter by dimension names, or by scalars of them.** Every name
  a level reads outside an aggregate, in its select, `WHERE`, `GROUP BY`,
  `HAVING` and `ORDER BY`, must be a dimension the rollup lists, or a row
  scalar whose definition reads only dimensions listed by name. A rollup that
  lists `ResourceAttributes` serves `HostName`, `CollectorVersion` and every
  other scalar defined from that map. A whole `WHERE` condition or `GROUP BY`
  expression whose names are no dimensions reads the dimension of its
  definition: `WHERE StatusCode = 'Error'` reads an `IsError` dimension, and
  `GROUP BY ResourceAttributes['service.name']` reads `ServiceName`. A part
  of a condition (`StatusCode = 'Error' OR …`) reads raw rows, and a select
  item that holds such an expression needs an alias. Route parameters and
  page filters are conditions too: their columns must be dimensions or
  scalars of dimensions; a page filter on `StatusCode` beside an `IsError`
  dimension reads raw rows.
- **Repeat the rollup's `where` in the query, or read the derived table that
  carries it.** A rollup with `where: "IsEntrySpan"` serves a query with
  `WHERE IsEntrySpan` or a condition of the same definition, which needs no
  dimension, and a derived table whose `where` is `IsEntrySpan`. A rollup
  with `where: "ErrorMessage != ''"` serves `WHERE ErrorMessage != ''`. A page
  filter never satisfies a rollup's `where`: its value is a query parameter,
  so the filtered column must be a dimension.
- **Read the view table alone.** A join, a `WITH`, a `UNION`, a subquery in
  an expression (`x IN (SELECT …)`), a window function, `*` and `_ts` read
  raw rows. A subquery whose `FROM` reads one view table is matched on its
  own.
- **Define metric readings as measures on `timeseries` tables.** Name each
  measure for its metric (`measures.md`). A generic `argMax(Value, TimeUnix)`
  returns one series' value when the group contains several series.
- **Include the series identity in per-series rollup dimensions**, and the
  accumulation start for cumulative counters and their rates. A per-series
  measure is read only when the query groups and filters by dimensions that
  stay constant within a series, apart from the time bucket.
- **Declare delta rates under `measures`.** Every rate requires
  `counter.nullable: false`, and cumulative rates also require
  `counter.monotonic: true`. Verify non-null values and epoch changes at
  resets before making those claims.
- **`uniqExact` reads raw rows.** Use `uniq` for distinct counts when an
  approximate count is acceptable. `uniq` is exact up to 65,536 values.
- **Add a time zone to time functions** such as
  `toStartOfHour(TimeUnix, 'UTC')` and `dateDiff(…, 'UTC')`. Rollups reject
  time functions without an explicit time zone.
- **Give grouped queries a time window.** Per-row tables and entity pages
  without a time range read raw rows. A window that does not align to whole
  buckets reads the rollup for its whole buckets and raw rows for its edges.

## When a query change can't reach it: DDL

|                | Query change                    | DDL change                                   |
| -------------- | ------------------------------- | -------------------------------------------- |
| Where it lives | a file in the workspace         | a running database's schema                  |
| Cost to ship   | edit + `noemata run` / validate | migration, blast radius, deployment-specific |
| Reversibility  | revert the file                 | often a rewrite/backfill                     |
| Default        | **prefer this**                 | only when the layout is provably the problem |

Ownership: Noemata manages the file store. The collector's exporter creates
the `otel_*` tables, or publication creates them from `table` entries when
`collect.schema` assigns them to Noemata. Anything else frames query is yours.
Declare schema changes as `table`, `column`, `projection`, or `rollup`
resources so publication applies them. A hand-applied DDL change outside
resources is deployment-specific and must be re-applied on a fresh
deployment.

Judge DDL by its effect on the installed frame packs: a good change speeds up
existing dashboards opaquely — same frames, fewer rows read. When a frame has
to change to benefit, put that change in a `*.overrides.*` overlay beside the
pack frame rather than editing the pack. When neither works, record the
finding — the layout change, what it would buy, what it would cost — without
executing it.

Technique, in rough order of leverage:

- **`ORDER BY` / primary key** — the largest effect and the hardest to change
  (new table + backfill). Columns you filter on go first; the time-first
  `otel_logs` PK vs the ServiceName-first metrics PK is the difference between
  the fast metric panels and the slow sparse-service log panels above.
- **Projections** — a second sort order inside the table, for scans the base
  PK can't prune. Costs disk; eligibility rules above. A projection ordered
  by an entity key (trace id, pod, host) cost 16–74% of its table on a copy of
  live data; a narrow one that lists only the columns a page reads cost 3% of
  a `SELECT *` projection.
- **Skip indexes** (bloom/`tokenbf_v1` on map keys/values, `minmax` on time)
  — only prune the raw indexed expression; an index plus a wrapped filter
  still scans. On a stored column a bloom or set index pruned granules
  without lowering CPU in every pack query measured: the queries are scoped
  by `ServiceName` and each granule mixes entities. Add one only after
  `EXPLAIN indexes = 1` shows it prunes and the query gets faster.
- **Materialized views** — insert-time triggers (not refreshed views); the
  cost moves to ingest. For repeated pre-aggregation and the
  trace-id-sorted lookup pattern. The collector's exporter creates the
  `otel_traces_trace_id_ts` table and its materialized view when
  `create_schema: true`. Every insert runs each view of its table, one after
  another unless `parallel_view_processing` is set. Each view adds its time to
  every insert. On the demo, 11 views took 81% of `otel_traces` insert time.
  Measure views in `system.query_views_log`. Exclude rows with empty
  `ProfileEvents` when `view_duration_ms`, `read_rows`, `written_rows`, and
  `peak_memory_usage` are all zero. Async inserts over the native protocol also
  log a placeholder row per view under the client insert. Join
  `initial_query_id` to the flush for async inserts. The `@clickhouse`
  Ingestion tab shows per-table and per-view costs. Neither object exists
  under `collect.schema: { "noemata": {} }`, and no pack view reads the table.
- **Map key → stored column** (a `column` resource; ideally
  `LowCardinality`) — the DDL answer to a hot Map read no query change can
  fix. View tables read the column where their scalars and `where` contain
  the subscript. A query that writes the subscript itself reads the column
  when it reads raw rows, unless it writes the subscript in a select item
  without an alias, a lambda, a subquery or a `WITH` entry, or qualifies it
  by the table name. Alias such items, for example
  `SpanAttributes['http.route'] AS route`.
  - **Install a table's stored columns as a set.** A subscript reads and
    parses the whole map, so a query gains only when every subscript it reads
    is stored. One query reading seven log attributes took 1,061 ms with none
    stored, 78 ms with all seven, and over 1,200 ms with any single one.
  - A query that selects the whole map (a trace waterfall, an attribute
    table) gains nothing.
  - A measure reads `ResourceAttributes` and `Attributes` for its series
    key, so stored columns speed metric pages up less, and not at all when
    the series key is the cost.
  - A stored column has no map bloom index. A filter that pruned through
    `M['k'] = v` reads more rows through the column until the entry declares
    `index: bloom_filter`.
  - A `SELECT *` projection stores no `MATERIALIZED` column, and an explicit
    projection item `m['k'] AS x` stores the whole map `m`. List the
    expression in the projection; the projection stores it in the stored
    column of an enabled `column` entry on its view table or a table in its
    import chain.
- **TTL** — `TTL <time col> + INTERVAL n DAY DELETE`. On a
  `ReplacingMergeTree`, anchor the TTL on the column the version derives from,
  or a newer version can expire before the row it replaced (resurrecting it);
  one-arg `ReplacingMergeTree(<version>)` never removes tombstones (only the
  two-arg form under `OPTIMIZE … FINAL CLEANUP`); `CREATE TABLE IF NOT EXISTS`
  does not retrofit a TTL onto existing tables.

The safety protocol, for any `ALTER`/`DROP`/`TRUNCATE`/`CREATE` on shared or
production data:

1. **Confirm with the user first**, stating the blast radius.
2. **Verify the target** — describe the table, check row counts and disk
   headroom (mutations need scratch space; a full disk blocks housekeeping).
3. **Prefer additive, reversible steps** — a new table + MV backfill over an
   in-place `ALTER`.
4. **Prototype on a disposable instance** (a local `noemata compose up` ClickHouse).
   To check only parsing/normalization, `SELECT formatQuery('<ddl>')` is
   read-only and returns the canonical form `SHOW CREATE TABLE` will report.
