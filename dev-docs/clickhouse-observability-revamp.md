# ClickHouse dashboard revamp: panels, SLOs, detectors and recommendations

Status: input for a revamp of the `@clickhouse` pack, not implemented. The rule
IDs below are proposals.

Input for revamping the `@clickhouse` pack. The pack must work against any
ClickHouse a Noemata deployment can reach — managed or self-hosted, one node or
a cluster, in a container or on a VM — so everything below is written against
the signals that are always present, with host and orchestrator telemetry
treated as optional enrichment.

The material comes from diagnosing "dashboards are slow to load" by hand on one
deployment. That deployment's numbers appear throughout as a **reference
measurement**, labelled as such. They are calibration evidence, not thresholds
to copy: its shape (4 vCPU, single node, ~42,000 queries/hour) is what exposed
how badly absolute thresholds travel.

## The thesis

**Detection coverage is largely present; calibration and the links between
signals are missing.** The pack ships 30 detectors. On the reference deployment they ran
hundreds of times each over 24 hours and stayed silent on every problem the
investigation found, with one exception that fired on the right table and said
nothing actionable. The reason generalises: most thresholds are absolute
numbers, and an absolute number is wrong on every machine except the one it was
written for.

Separately, no panel or SLO starts from the symptom a person reports — how long
a dashboard takes — and decomposes it into causes, so an investigation starts
from scratch each time.

Priorities, in order:

1. **Express thresholds relative to capacity**, not as constants.
2. **One decomposition path** from user-visible latency down to its causes.
3. **Panels for what has no representation today**: the client's own admission
   queue, part size against merge cost, and self-telemetry volume.
4. **Recommendations attached to detections.** The pack supports
   `recommend: { title, body, name?, where?, attributes? }` and ships titles
   with its recommendations, so a detection can include a suggested fix.

## Signal tiers

Which tier a panel, SLO or detector needs decides whether it can ship enabled by
default. Anything in tier 2 or 3 must degrade to silence when its data is
absent, never to a wrong answer.

| Tier  | Source                                                                                                                      | Always available?                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **0** | ClickHouse's own `system.*` tables                                                                                          | Yes — the pack reads the database directly, no collector in the path |
| **1** | Noemata's own client telemetry (`noemata.db.*` spans and metrics, `log_comment` tags)                                       | Yes, whenever Noemata is the client issuing the queries              |
| **2** | Host and process telemetry via an OTel collector (CPU, memory, pressure, cgroup limits)                                     | Optional                                                             |
| **3** | Orchestrator metadata (pod requests and limits, node capacity, replica counts, disruption budgets) — Kubernetes is one case | Optional                                                             |

Tier 0 caveats worth encoding, because they decide whether a panel can be
trusted at all:

- The history logs (`query_log`, `part_log`, `metric_log`,
  `asynchronous_metric_log`, `error_log`, `opentelemetry_span_log`) exist only
  when enabled in server config, and each is created on first write. A
  time-bound panel over a log a server never enabled shows an empty chart, not
  an error. Probe `system.tables` before trusting one.
- Some tier-2 facts have tier-0 proxies. `system.asynchronous_metrics` carries
  `OSUserTimeNormalized`, `OSSystemTimeNormalized`, `LoadAverage1` and
  `PSI_CPU_some` — read from the host, so they arrive without a collector but
  describe the whole machine rather than ClickHouse's share of it. On a shared
  host they overstate ClickHouse's cost; say so in the caption.
- Core count is not reliably knowable from inside ClickHouse.
  `max_threads auto(N)` and `NumberOfPhysicalCPUCores` report what the server
  believes, which on a managed service or under a cgroup quota may differ from
  the entitlement. Anything capacity-relative should prefer a tier-3 value when
  present and fall back to the server's own view with that uncertainty noted.

## Reference measurement

One deployment during the investigation: single node, 4 vCPU, ClickHouse 26.8,
~65 GiB on disk, running both the application's data and its own
self-telemetry. Two rows — non-query CPU and concurrent merges — were later
found to measure a fault rather than a baseline; see _Corrected baseline_ below
the table.

Every query behind these numbers groups by `database`. `system.part_log` and
`system.parts` have no implicit database scope, so a predicate on `table` alone
sums production, per-worktree and scratch databases together. That mistake
attributed a 38% CPU cost entirely to the production database when it was split
roughly evenly with a leftover worktree database.

| Quantity                                              | Value                                                              | Tier  |
| ----------------------------------------------------- | ------------------------------------------------------------------ | ----- |
| Cores as the server sees them                         | 4 (`max_threads auto(4)`)                                          | 0     |
| Host CPU busy (6 h avg)                               | 1.48 of 4 cores                                                    | 0     |
| Query CPU (6 h avg)                                   | 0.64 cores — **43%** of busy time                                  | 0     |
| Non-query CPU                                         | 0.85 cores — **57%** (merges, log flushes, async-insert buffering) | 0     |
| CPU pressure (`PSI_CPU_some`, avg300)                 | 22%                                                                | 0     |
| Queries                                               | ~42,000/hour (11.7/s)                                              | 0     |
| Concurrent merges                                     | 1.9–2.4 continuously, max 8–11                                     | 0     |
| Active parts                                          | ~2,700; max per partition 15                                       | 0     |
| Merged rows against inserted rows                     | 88–218k/s against 2.2–3.1k/s (~40×)                                | 0     |
| Merge wall split                                      | application tables 95.3%, system logs 4.7%                         | 0     |
| Median new-part size                                  | 34 KiB (2.2 KiB on one MV target)                                  | 0     |
| Spans emitted per traced query                        | **41.1**, 259.8 spans/s total                                      | 0     |
| Trace table rows written by ClickHouse's own span log | **72.4%**                                                          | 0     |
| Panel query p50 / p95                                 | ~1,000 ms / 3,664 ms                                               | 1     |
| Panel query CPU (median)                              | 0.23–0.27 s — flat across all load levels                          | 0 + 1 |
| Client admission queue wait (mean / p95)              | 768 ms / 4,988 ms; depth to 86                                     | 1     |
| Dashboard render (1 client / 2 concurrent)            | 6.8 s / 18.7 s p50                                                 | 1     |
| Per render                                            | 20 queries, 17 s CPU, 4.4 GB decompressed                          | 0 + 1 |

Two derived facts worth putting in panel captions, because both were
counter-intuitive during the investigation:

- **A render's floor is CPU, not scheduling.** 17 s of CPU across 4 cores cannot
  finish in under 4.3 s however it is scheduled. Panel query CPU stayed at
  ~0.25 s median whether the server was quiet or saturated, so every bit of the
  latency variation was waiting.
- **Average utilisation hides burst pain.** The server averaged 37% busy. The
  problem is shape: a dashboard asks for every core for several seconds while
  background work holds a fifth of them.

### Corrected baseline

The non-query CPU figure measured a defect rather than ordinary background work.
A `TTLDropMerge` spin loop had been retrying the same fully-expired parts about
2.1 times a second for five days, writing nothing on each attempt. With the loop
removed:

| Quantity          | During the investigation    | Steady state    |
| ----------------- | --------------------------- | --------------- |
| Non-query CPU     | 0.85 cores — 57%            | ~10% of 4 cores |
| Concurrent merges | 1.9–2.4 avg, max 8–11       | 0.46 avg        |
| TTL drop merges   | 185,427/day, 0 rows written | 0               |

Merge amplification at ~40× is unaffected, because the loop wrote no rows and so
contributed nothing to that ratio.

The loop consumed 38% of a four-core server for five days while all 30 shipped
detectors stayed silent. `background_cpu_share` below, the detector proposed to
catch this class of problem, would have fired on the symptom without naming the
cause. Reaching the cause needed `merge_reason`, which is why the panels and
detectors below carry that dimension.

## Why the shipped detectors stayed silent

Measured on the reference deployment over 24 hours. The pattern is the lesson,
not the particular numbers.

| Detector               | Threshold                                                       | Reference value                | Runs / fired | Why silent                                                                                          |
| ---------------------- | --------------------------------------------------------------- | ------------------------------ | ------------ | --------------------------------------------------------------------------------------------------- |
| `tiny_inserts`         | `count()/3600 > 10` inserts/s **and** `avg(WrittenRows) < 1000` | 0.65 inserts/s, 140 rows       | 30 / **0**   | The rate gate assumes a high-volume writer. A low-rate writer producing small parts cannot trip it. |
| `merge_backlog`        | `max(ActiveMerges) > 15`                                        | 1.9–2.4 avg, max 8–11          | 351 / **0**  | Absolute. 15 concurrent merges is unreachable on a small server and trivial on a large one.         |
| `long_running_query`   | `max(ElapsedSec) > 1800`                                        | worst 35 s                     | 258 / **0**  | Half an hour detects a hung query, which is a different concern from a slow one.                    |
| `slow_selects`         | SELECT p95 > 2000 ms                                            | panel p95 3,664 ms             | —            | **`enabled: false`** — the one detector matching the reported symptom is off.                       |
| `parts_per_partition`  | 500 / 700 / 900 per partition                                   | 15 per partition, ~2,700 total | 160 / **0**  | Per-partition counts stay low under fine-grained partitioning while the table-wide total grows.     |
| `insert_pressure`      | delayed or rejected inserts                                     | none                           | 364 / **0**  | Correct. Silence here is accurate.                                                                  |
| `saturation_watchlist` | saturation **errors**                                           | none                           | 391 / **0**  | CPU starvation raises no error, so an error-based signal cannot see it.                             |
| `merge_backlog_growth` | new parts outpacing merges, 1 h window                          | fired on the busiest table     | 389 / **16** | Fired correctly and repeatedly, flapping between values, naming the table but not the cause.        |

### Recalibration

- **Make capacity-relative thresholds the default.** `merge_backlog` as
  `max(ActiveMerges) > cores/2` sustained would have fired here continuously and
  correctly, and would not misfire on a 64-core server. Same for any pool-size
  or concurrency threshold.
- `tiny_inserts`: drop the insert-rate gate and express the condition as **bytes
  per part**. Rows per insert is not comparable across tables whose row widths
  differ by two orders of magnitude; part size is. Anything sustained below
  roughly a megabyte is worth advice.
- `long_running_query`: keep it as the hung-query rule, and add a separate
  interactive-latency rule at a duration that matters for someone waiting.
- `slow_selects`: enable it, and split by work kind so background queries do not
  mask interactive ones.
- `parts_per_partition`: add a table-wide companion. Per-partition is the wrong
  denominator when partitioning is fine-grained.
- `saturation_watchlist`: pair the error signal with a pressure signal.

## Proposed panels

### 1. The decomposition path (new tab)

The highest-value addition: one tab that answers "why was that slow", each row
narrowing the cause. Tier 0 plus tier 1. Every statement Noemata issues carries
`log_comment` with `app`, `component`, `kind` and, for scheduled evaluation, the
workflow reference — so all of this groups without new instrumentation.

1. **Query latency by work kind** — p50/p95 of `query_duration_ms` grouped by
   the kind in `log_comment`. Separating interactive from scheduled work is what
   makes the rest legible; an aggregate across kinds means nothing when the kinds
   differ in cost by two orders of magnitude.
2. **Latency decomposition for interactive queries** — CPU time
   (`ProfileEvents['OSCPUVirtualTimeMicroseconds']`), thread wait
   (`OSCPUWaitMicroseconds`), and the remainder, stacked. On the reference
   deployment CPU was 0.25 s against 1.0 s wall, so this panel would have shown
   75% waiting.
3. **Same query, different load** — median duration bucketed by concurrent CPU
   demand, with the query's own CPU as a second series. Flat CPU against rising
   latency is the signature of contention, and it rules out "the query got more
   expensive" without further digging.
4. **Cores accounted for** — host busy cores from `asynchronous_metrics`
   against query CPU from `query_log`. The gap is background work. This single
   panel is what turned the investigation around, and nothing in the pack shows
   it. On a shared host, caption it as machine-wide rather than ClickHouse's
   share.
5. **CPU pressure** — `PSI_CPU_some`. The only signal that distinguishes "busy"
   from "starved", and it needs no collector.

### 2. Part and merge economics (extend Storage / Ingestion)

The existing tabs report part and merge _counts_. What was missing is their
**cost**, which is what consumed the server.

6. **Bytes and rows per new part, by table** — from `part_log` where
   `event_type = 'NewPart'`. Small parts are the input to merge amplification
   and are invisible in a count.
7. **Merge amplification** — merged rows against inserted rows as a ratio.
   Sustained 40× was the headline number and has no panel today.
8. **Merge work in cores, split by `merge_reason`** — `sum(duration_ms)` of
   `MergeParts` divided by elapsed. Expressing it in cores rather than counts is
   what makes it comparable to query CPU on panel 4. The reason dimension
   separates "merges cost 38% of the server" from "TTL drops cost 38% of the
   server and wrote nothing".
9. **Merge cost per GiB merged** — `sum(duration_ms)/1000` over
   `sum(size_in_bytes)` in GiB, by table. One ratio isolates a table whose
   merges are expensive for reasons other than volume: on the reference
   deployment the affected table read 12,268 s/GiB against 367–721 for every
   peer, a 17–33× outlier that named it in a single query.
10. **Writers per table** — rows written per table split by source. On the
    reference deployment the largest writer to the busiest table was ClickHouse
    itself, which no current panel can reveal.

### 3. Self-telemetry volume (new)

11. **Spans per traced query, and span volume by work kind** — 41 spans per
    query, with two background kinds accounting for 81% of the volume, is the
    kind of fact that belongs on a dashboard rather than being rediscovered.
    Needs the recursive walk described under _Instrumentation gaps_.
12. **Self-observability share per table** — what fraction of a table's rows
    come from the system watching itself. At 72.4% the reference deployment
    spent most of its largest table on its own operation.

### 4. Admission and queueing (new — client side, tier 1)

Nothing in the pack shows this, and it was the largest single term in
interactive latency: 63% of a query's server-side time, 78% at p95.

13. **Queue wait, depth and in-flight against the configured limit** — from
    `noemata.db.client.queue.duration`, `…queue.pending` and
    `…requests.in_flight`. Plotting in-flight against the limit is how you see
    the limiter saturate.
14. **Fan-out per render** — queries per render session and their summed CPU. A
    dashboard asking for 20 queries and 17 s of CPU is a property of the
    dashboard, and belongs beside the latency it causes.
15. **Cache outcome** — hit/miss split with time saved. In one render 38 misses
    preceded 176 hits, and the misses averaged 5.4 s.

## Proposed SLOs

The pack has no SLOs. Four are worth defining. Targets are expressed so they
can be set per deployment; the reference values show where one deployment
started.

| SLO                           | SLI                                                       | Suggested target | Rationale                                                                                                                                                                     |
| ----------------------------- | --------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Interactive query latency** | Fraction of interactive-kind queries under 1 s            | 95%              | The only SLI tracking the reported symptom. Reference p50 was already ~1 s, so it starts as a near-miss and improves as fan-out and caching land.                             |
| **Dashboard render**          | Fraction of render spans under 5 s                        | 90%              | Reference single-client p50 was 6.8 s, so this starts red deliberately: the CPU floor means it is unreachable without cutting fan-out or adding capacity, which is the point. |
| **Query CPU share**           | Query CPU ÷ busy CPU                                      | ≥ 60%            | Reference 43%. Encodes "the database should mostly be serving queries". Rising background work burns it without any single query getting slower.                              |
| **Ingestion freshness**       | Fraction of minutes where `now() − max(Timestamp)` < 60 s | 99.5%            | A guard rather than a stretch. This is the SLO a collector restart or a host disruption burns, which makes it the right one to point a capacity or scheduling decision at.    |

Deliberately **not** SLOs: merge backlog, part count, CPU pressure. Those are
causes, and belong in detectors that explain a burn rather than in the SLO set.

## Proposed new detectors

Thresholds are capacity-relative wherever capacity matters, with the reference
value given for calibration.

| Detector                 | Condition                                                                                                  | Tier  | Reference                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------- |
| `background_cpu_share`   | Non-query CPU > 50% of busy CPU, sustained                                                                 | 0     | 57%                                                   |
| `cpu_starvation`         | `PSI_CPU_some` avg300 > 20%                                                                                | 0     | 22%                                                   |
| `small_parts`            | Median new-part size below ~1 MiB for a table, sustained                                                   | 0     | 34 KiB                                                |
| `merge_amplification`    | Merged ÷ inserted rows > 10× over an hour                                                                  | 0     | 40×                                                   |
| `ttl_merge_no_output`    | `TTLDropMerge` merges writing zero rows, with `uniqExact(merged_from)` far below `count()` over the window | 0     | 185,427 merges/day against 4 distinct input part sets |
| `retention_not_enforced` | A table's oldest row older than the TTL its own DDL declares                                               | 0     | 117 days of data under a 7-day policy                 |
| `self_telemetry_share`   | A system's own rows > 50% of a table's writes                                                              | 0     | 72.4%                                                 |
| `unread_system_log`      | A log table with sustained writes and no reads over a full retention period                                | 0     | 471k rows/hour, zero reads in 24 h                    |
| `query_queue_saturated`  | In-flight at the client's connection limit, or queue p95 > 2 s                                             | 1     | p95 4,988 ms, depth 86                                |
| `panel_fanout`           | A render issuing more than ~25 queries or ~10 s of CPU                                                     | 1     | 20 queries, 17 s                                      |
| `detector_cost`          | One scheduled workflow above 10% of all query CPU                                                          | 0 + 1 | 15.6%                                                 |
| `query_cache_unused`     | Cache configured with a near-zero hit rate                                                                 | 0     | 1 GiB allocated, 0 entries, every query a miss        |
| `capacity_mismatch`      | Cores the server believes it has differ from its entitlement                                               | 0 + 3 | server saw 4, request was 3, no cap                   |

`detector_cost` deserves emphasis. The most expensive query on the reference
deployment was a detector, and the framework had no view of its own expense. Any
pack shipping scheduled queries should measure their cost the way it measures
everything else.

The last two exist because `background_cpu_share` is not enough on its own. It
reports that background work is expensive, which is where a diagnosis starts.
`ttl_merge_no_output` names a specific cause, costs one query over `part_log` to
test, and would have saved five days of a server's time here.

`retention_not_enforced` covers a failure with no CPU symptom. Retention stopped
working silently in two ways on the reference deployment. Parts written before
an `ALTER … MODIFY TTL` carry no TTL metadata
(`delete_ttl_info_max = 1970-01-01`), so the server never treats them as
expired. Expired rows also accumulate when the merges meant to remove them never
complete. Neither appears in any CPU, latency or part-count panel. Comparing a
table's oldest row against the TTL in its own DDL catches both, and reads
`system.parts` and `system.tables`.

## Recommendations

A detection reports a problem; a recommendation says what to do. Grouped by
tier, because that decides what can ship enabled.

### Tier 0 — ClickHouse alone

| Recommendation                                       | Derived from                                                                                                                                     | Reference                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| **Enable the query cache**                           | Cache sized above zero while every `query_cache_usage` is `None` over a day                                                                      | 1 GiB allocated, 0 entries, 1.1M queries                                        |
| **Set `query_cache_system_table_handling`**          | Exception code 719, or cached-eligible queries whose `tables` include `system.*`                                                                 | Two panels threw 719 on first attempt                                           |
| **Raise insert batch size**                          | Median new-part bytes from `part_log`, with `asynchronous_insert_log` inserts-per-flush to say whether the server or the client sets granularity | 34 KiB parts, one insert per flush → the client sets it, so advise the client   |
| **Trim or bucket a Map column**                      | `CompressedReadBufferBytes ÷ read_bytes` per normalized query                                                                                    | 20× — invisible in `read_bytes`, which is why cost analysis must use the former |
| **Add a projection or reorder the sort key**         | `read_rows ÷ result_rows`, joined to `system.tables.sorting_key` to check the filter column leads the key                                        | A time-bucket-first key meant a service filter pruned nothing                   |
| **Drop an unread system log**                        | Write volume from `part_log` against reads from `query_log.tables`                                                                               | 471k rows/hour written, zero reads in 24 h                                      |
| **Cap `max_threads` for a workload**                 | `peak_threads_usage` against core count, with `ConcurrencyControlSlotsDelayed`                                                                   | 4 threads requested, 2 slots acquired, 7,521 delayed grants/day                 |
| **Reduce a detector's own cost**                     | `query_log` by workflow reference as a share of query CPU                                                                                        | 15.6% for one rule                                                              |
| **Break a self-observability loop**                  | Rows per table split by writer                                                                                                                   | 72.4%                                                                           |
| **Bound a query that ignores the time picker**       | Frames using an unbounded query expression, cross-checked against `read_rows`                                                                    | One rule scanned 17.3M rows every four minutes                                  |
| **Align the partition key with the retention class** | A TTL expression containing a conditional, together with `ttl_only_drop_parts = 0`, both read from `system.tables`                               | A per-service retention exception made every expiry a rewrite of 97% of a part  |

### Tier 2 — with host and process telemetry

| Recommendation                          | Derived from                                                 | Reference                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Right-size the CPU reservation**      | Process CPU p95 against the reservation                      | Reserved 3 cores, averaged 0.63, burst to 4                                                                                                       |
| **Do not impose a CPU cap**             | No quota set, zero throttling, and a bursty profile          | A cap would throttle exactly the bursts interactive queries depend on. Worth shipping as advice _against_ a change someone will otherwise propose |
| **Reclaim or use an idle cache budget** | Configured cache sizes against resident memory and hit rates | 5 GiB uncompressed cache configured and never enabled per query, against 1.9 GiB resident                                                         |
| **Persist a collector's sending queue** | An exporter with a sending queue and no storage extension    | The queue was in-memory, so a restart dropped whatever it held                                                                                    |

### Tier 3 — with orchestrator metadata

| Recommendation                           | Derived from                                                                                                           | Reference                                                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Consolidate underused hosts**          | Host allocatable against summed reservations, discounting per-host agents that deduplicate on merge                    | Two hosts at under a third of allocatable                                                                                                                                     |
| **Reconsider the instance family**       | The instance-type label, plus the provider's discount eligibility and per-core characteristics for a database workload | A general-purpose family cost the same as a better-suited one once the provider's sustained-use discount was counted, because the general-purpose family was excluded from it |
| **Give a critical singleton redundancy** | Single-replica workloads on an ingestion path with no disruption budget and no anti-affinity                           | Losing one host stopped all ingestion                                                                                                                                         |
| **Restore a scheduling invariant**       | A database pod running on a host missing the label or taint its placement depends on                                   | Applied by hand, so silently lost after host replacement                                                                                                                      |
| **Warn before a drain**                  | A disruption budget reporting zero allowed disruptions                                                                 | A host upgrade would block rather than evict                                                                                                                                  |

### Across tiers, which is where the answers were

These could only be reached by correlating sides, and none can be expressed
inside one tier. They are the reason the revamp is worth doing.

| Recommendation                                                   | Derived from                                                                                        | Reference                                                                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Reconcile believed cores against entitlement**                 | The server's own core count against its cgroup quota, weight and the host's allocatable             | The server sized thread pools and its concurrency soft limit from the host's cores while reserving fewer. On a shared host it would oversubscribe against capacity it does not get               |
| **Derive the client connection budget from cores**               | The client's connection limit against core count and `concurrent_threads_soft_limit_ratio_to_cores` | 8 permits × 4 threads on 4 cores, with the budget a hand-set literal in config                                                                                                                   |
| **Choose between adding capacity and cutting background work**   | Background CPU in cores against allocatable                                                         | 0.85 of 4 cores background, of which a stuck TTL loop turned out to be roughly 1.5 threads. The ratio says which fix is cheaper, and here it pointed at work that should not have existed at all |
| **Attribute a latency SLO burn to a cause outside the database** | Client-side latency and queue wait against host CPU pressure and neighbour usage                    | p95 3,664 ms with 78% queueing, on a host at 23% average utilisation. Neither side alone explains that                                                                                           |
| **Size ingest batching from the writer's own config**            | Part sizes against the collector's queue and batch settings                                         | 34 KiB parts against a 5,000-item minimum said the batcher was not aggregating — a collector-side conclusion drawn from database-side evidence                                                   |
| **Catch a stale published definition after a rollout**           | Definition versions in the file store against the running code's version                            | A rule served from the file store predated the fix the deployed image carried. The rollout reported success and changed nothing                                                                  |

That last one generalises well past its incident. Wherever definitions live in a
store and code lives in an artifact, a deployment can serve one version of a
rule while running another, and neither half notices. Comparing the two is
cheap.

## Instrumentation gaps

Three proposals cannot be built as things stand.

1. **The client's queue-duration histogram carries only `db.system.name`.**
   Panel 12 can show total queue wait but cannot split it by work class or kind,
   so it cannot answer "is interactive traffic queueing behind scheduled work".
   Adding `noemata.db.work_class` to `METRIC_DB_CLIENT_QUEUE_DURATION` in
   `packages/clickhouse/src/shared/db/request_limiter.ts` is a one-line change;
   the attribute already exists on the span.
2. **ClickHouse's child spans carry no query id.** Only the root `query` span has
   `clickhouse.query_id` and `clickhouse.setting.log_comment`, so attributing
   span volume to a work kind needs a `WITH RECURSIVE` walk from each root.
   Grouping by `TraceId` instead is **wrong and actively misleading**: many
   queries share one trace when a caller runs a batch of work under a single
   span, and taking any kind per trace mislabels whole batches. That mistake
   produced a confident, wrong reading during the investigation — worth a
   comment wherever this panel lands.
3. **Render spans are their own trace roots**, with query spans in separate
   traces, so a render cannot be decomposed by trace structure. The
   investigation correlated them through the render session id and query id
   instead. Either link the spans or document those correlation keys as the
   supported path.

## Keep the dashboard off the critical path

The revamp must not become an instance of the problem it diagnoses.

- **Two panels reading `system.query_log` cost 3.41 s and 1.63 s of CPU — 30% of
  one render's total.** `query_log` is wide and Map-heavy, so a panel over it is
  among the most expensive things a dashboard can do. Bound every such panel
  tightly by `event_time`, prefer named columns over Map lookups, and use
  `metric_log` for anything a counter can answer.
- **Cost queries with `ProfileEvents['CompressedReadBufferBytes']`, not
  `read_bytes`.** One render read 676 MiB and decompressed 13.07 GiB; the cost
  is decompression, and `read_bytes` hides it.

## Open questions for the follow-up

1. Should the interactive-latency SLO be per frame? A 20-query dashboard and a
   3-query one have different floors, and one global target is wrong for one of
   them.
2. Should `detector_cost` gate scheduling — refusing a rule that exceeds a CPU
   budget — or only report? Reporting is safe; gating risks silencing detection
   exactly when the system is busiest.
3. Where should capacity-relative thresholds get their core count on a managed
   service, where neither the server's own view nor a cgroup quota describes the
   entitlement?
4. Should tier 2 and 3 recommendations ship enabled with a presence check, or
   stay opt-in? A presence check risks advising from partial data; opt-in risks
   never being switched on.
