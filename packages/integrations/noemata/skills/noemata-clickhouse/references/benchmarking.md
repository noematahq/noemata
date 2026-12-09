# Benchmarking & profiling

How to measure a query so the number means something. The idiom for sending
SQL is in [the skill root](../SKILL.md) (raw POST body, `FORMAT Null`, both
query caches off).

## Prefer deterministic facts over durations

Noemata deployments rarely run on quiet bare metal, so a duration measures
load as much as the query. Establish a result on the facts that don't drift,
roughly in this order:

1. **Scan counters** — `read_rows` / `read_bytes` from `X-ClickHouse-Summary`
   or `system.query_log`. Where the read touches a `Map` column, cost it with
   `ProfileEvents['CompressedReadBufferBytes']`: extracting one key
   decompresses the whole column, and `read_bytes` counts only the compressed
   bytes (676 MiB read against 13 GiB decompressed on one attribute-map scan).
2. **Pruning** — granules selected/total per index from `EXPLAIN indexes=1`
   (also shows whether a projection served the read:
   `ReadFromMergeTree (proj_…)`); parts/rows/marks from `EXPLAIN ESTIMATE`,
   which does not execute at all — the tool for scan A/Bs on a shared box.
3. **Per-step actuals** — `EXPLAIN ANALYZE` (ClickHouse ≥ 26.7) executes,
   discards rows, and annotates the plan with rows in→out per step. The row
   counts are deterministic; its timings inherit load.
4. **Memory** — `system.query_log.memory_usage`. The `X-ClickHouse-Summary`
   header reads 2.6–4.7× lower for the same `query_id`; scan counters agree
   between the two, memory does not.
5. **CPU** — `ProfileEvents['UserTimeMicroseconds']`, stable where wall time
   is not (a repeated identical query spread 29–229% in wall time across five
   runs — enough to reverse a verdict). Compare it with
   `OSCPUWaitMicroseconds` to distinguish execution from runnable threads that
   the OS could not schedule; both counters sum across query threads and can
   exceed wall time. `ConcurrencyControlQueriesDelayed` /
   `ConcurrencyControlSlotsDelayed` name a third cause: ClickHouse's own
   concurrency control withheld thread slots. `concurrent_threads_soft_limit_num`
   sets that limit, so a query delayed there is not waiting on the machine's
   cores.

Wall time comes last, and only once the facts above already agree with the
conclusion. `EXPLAIN PLAN` / `PIPELINE` show plan shape and join order; the
`elapsed_ns` of any `EXPLAIN` is pure planning cost (no scan) — how to
measure analyzer cost by itself.

## `system.query_log`

The retrospective view. Group by `normalized_query_hash` (cast `::String` —
it exceeds JS safe integers) or `normalizeQuery(query)`. Noemata queries have
an `http_user_agent` beginning with `noemata`. Server client requests use
`noemata clickhouse-js/…`; queries relayed from the browser use `noemata`.
`query_log.tables` lists the _physical_ tables read. View aliases compile to
CTEs and do not appear in `tables`, which helps separate dashboard queries
from application traffic. `tables` is sorted alphabetically, and an insert's
`tables` also lists every materialized-view target, so `tables[1]` is not
necessarily the insert target. Use `system.part_log` to count writes per
table. Attribute a specific run via `query_id`; `noemata run` query IDs join
to it.

## Method

- **Pin an absolute time window** (`Timestamp >= '…' AND Timestamp < '…'`) so
  every variant and every rerun reads the same rows — scan counters become
  directly comparable, and TTL/ingest drift disappears between runs. Two cache
  caveats: keep `use_query_cache=0, use_query_condition_cache=0` on every run
  (a deployment-enabled query cache would otherwise serve a repeated
  statement without reading, and the condition cache skips granule
  evaluation between runs), and treat the mark/page caches — which cannot be
  turned off per query — by discarding each variant's first run and
  interleaving the rest, so both sides are equally warm.
- **A short query needs its signal amplified before an A/B means anything.**
  Sub-100 ms runs are mostly fixed overhead. Repeat each variant (≥5,
  interleaved) and compare **minima** of the CPU counter, with a no-op
  variant as the floor — an effect invisible against the floor isn't there.
  When repetition isn't enough, scale the work itself — a wider absolute
  window, or a `numbers(N)` harness for pure expression cost — identically
  for every variant.
- **Profile at the page's real default window** (`noemata run` reports the
  effective window) — a forced-wide range is a different query.
- **One report row is one read, not one execution.** A page issues the same
  query from several blocks and Noemata's query cache collapses them: rows
  labelled `shared` or `hit` did no database work and carry no counters. Read
  cost off `miss` / `bypass` rows.
- **A repeated query within a cache TTL measures the cache**, not the layer
  under it — ClickHouse-side and Noemata-side both. Disable ClickHouse's via
  settings; for Noemata's, vary the statement or wait out the TTL.
- **Micro-benchmarks lie by column pruning.** An isolated `SELECT <expr>(col)`
  gets the column pruned and reports ~1 ms for any variant — measure the
  expression inside the real query shape.
- **Don't mint a rule from one benchmark.** Before generalizing a result into
  guidance, sweep the scale and cardinality axes it depends on (row count,
  distinct keys, series count) and check the effect survives at the sizes
  production actually runs — e.g. the grouping-key lever in
  [performance.md](performance.md) washes out below a few million rows.
