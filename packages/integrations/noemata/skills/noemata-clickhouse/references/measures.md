# Measures & metric readings

Declare a **measure** — a `with` entry of `{ "counter" | "level" | "rate" |
"distribution": … }` on a `timeseries` table — instead of hand-writing metric
SQL. The compiler derives SQL that is exact at every bucket width; hand-written
forms are usually right over one whole window and wrong once a chart buckets
it. Declaration syntax, the kinds, and the verification probes:
`@frames/@noemata/docs/frames/measures.md`.

This reference is the laws behind the readings: what a measure declaration
still leaves to you, and what to get right when you must write metric SQL by
hand (probes, notebooks, raw SQL).

## What a measure still leaves to you

- **Probe a measure's claims when declaring it, and again when an emitter
  changes.** `noemata test` does not verify identity, monotonicity, or non-null guarantees against raw samples. The docs page carries three probes, each
  over the measure's own rows: duplicate samples per `(identity, timestamp)`
  (merged series), fall-vs-rise within one accumulation epoch (counter vs
  gauge — the ratio separates the populations by nine orders of magnitude),
  and distinct `accumulation_start` per series (cumulative vs delta).
- **Put source guarantees on the counter.** `nullable: false` asserts that
  its selected value expression cannot return NULL. Only a cumulative counter
  accepts `monotonic: true`, which asserts no decreases within a series and
  its accumulation epoch, or the whole series if no epoch is declared. Rates
  use their source counter's guarantees; rollups do not accept either field.
- **`IsMonotonic` is the emitter's claim, and emitters lie** — e.g. a Python
  GC "counter" that reports current per-generation counts. Probe each
  measure's own narrowed rows; aggregated over all metrics the liar vanishes.
- **Keep a measure's `where` to columns `identity` already covers** (a key
  part, or a subscript of a map key part). Such a predicate is constant across
  a series, so the lowering applies it with an `-If` combinator and every
  measure on the table shares one window partition; a predicate outside the
  key masks into the partition key and multiplies sorts (measured 2.3× at
  three measures, growing with count).
- **Narrow a stream's `identity` to the columns that key the series**,
  rather than inheriting a whole `ResourceAttributes` map. Every measure
  hashes each identity part per row, so a map part reads the map: measured
  420.6 MiB against 65.9 MiB (4.4 s against 1.1 s) over the same 740 k
  rows once a host stream keyed on
  `(HostName, ProcessPid, MetricName, Attributes)`. Narrowing is a claim
  about the data: run the merged-series probe under both keys and require
  the same group count before keeping it.
- **Author a metric predicate where the compiler can fold it into the stream
  CTE, and read the compiled SQL to confirm it landed.** The fold happens
  only on the query compiled at the stream's level, and only when every
  aggregate the query reaches or computes carries a predicate: a measure's
  `where` and an `-If` condition (`countIf(…, cond)`, an authored
  `anyIf(…)`) contribute theirs to the union. One unfiltered aggregate
  (`max(TimeUnix)`, `avgOrNull(Value)`) disables the narrowing for the
  whole query. A query's own `where` still prunes it: when the CTE computes
  `lagInFrame(…) OVER (…)` for a selected `counter` or `rate`, ClickHouse does
  not move a filter below the window, so the compiler moves each conjunct
  that is constant across a series into the CTE itself: built from
  `identity` and `descriptive` entries, `accumulation_start`, a column
  `identity` names whole (any key of such a map), literals, and deterministic
  functions of those. An `IN` subquery over an earlier CTE can move into the
  stream CTE when its left side uses only those expressions and the subquery
  reads a view table only through its own query level. For example, a nested
  subquery can read one view table in its `FROM`. Put this filter in the
  measure's CTE to read a measure for a subset of series selected by another
  CTE, such as a process tree. A conjunct over `Value`, the timestamp,
  `rand()`, or another key of a map an `identity` entry reads by key stays above the
  window and prunes nothing. List a dimension that describes the series
  without keying it (an executable name next to a PID) in `descriptive`, not
  `identity`: `identity` splits series, so a renamed process would open a
  second epoch and count its pre-rename value twice. Measured on the host
  top-processes table: `MetricName IN (…)` moved into the CTE cut 8.2 s to
  4.5 s CPU. A host predicate does not substitute
  for pinning: `ResourceAttributes['host.name']` is not in the sort key,
  so it prunes nothing (identical `read_rows` with and without it) and
  only adds its own subcolumn read.
- **A query that folds rows (a `GROUP BY`, a `DISTINCT`) folds in a measure's
  `where` alone.** Narrowing drops the rows it empties, and only a measure's
  `where` earns that: its empty reading is `0` for a group that never reported
  the metric. An `-If` the query writes itself, or an aggregate scalar a view
  declares as plain SQL, reads a true `0` in an empty group, so neither
  narrows a folding query — a timeseries counts as one, since `_time_bucket`
  is a group key. A view scalar that combines measures and calls no aggregate
  of its own (`CpuCoresUsed / nullif(CoresLogical, 0)`,
  `ProcessCpuSeconds / _time_grain`) narrows like the measures it reads;
  one that adds its own aggregate (`Rate / count()`) does not. To prune
  by such a predicate, write it in the query's own `where` or a derived table,
  which prunes the scan the same way and says the empty groups should be gone.
- **A folding query folds in only the conjuncts of that `where` that can skip
  granules.** Two shapes qualify: one that reads its columns whole — named
  outright, or through a call over one (`toStartOfFiveMinutes(Timestamp) >= …`
  reads 45/245 against a key of `toStartOfFiveMinutes(Timestamp)`;
  `MetricName != …` reads 185/245) — and a positive `=`/`IN` on a value read
  out of a map, which the `mapValues` bloom filter answers
  (`LogAttributes['event'] = 'e5'` reads 25/245, `IN` two values 49/245).
  Everything else stays in the aggregate: over a map lookup, `!=`, `NOT IN`,
  `NOT LIKE`, `LIKE`, `NOT BETWEEN` and `IS NOT NULL` each read 245/245, so
  `MetricName = 'x' AND Attributes['ok'] != 'true'` folds in the metric alone
  and the groups whose rows all matched `'true'` come back reading 0. All
  measured on 26.7 over the `metrics_sum` and `otel_logs` DDL in this repo.
- **Parenthesise a `where` of `a OR b`** — it gets AND-ed with guards, and
  `AND` binds tighter, so the guard silently stops applying to the first arm.
- **Scope a `distribution` to one metric.** Histogram bucket arrays of
  different lengths are padded, not refused — a predicate spanning two ladders
  silently folds a 16-bucket metric into a 23-bucket one.
- **Floor the bucket width at 2× the emitter cadence**
  (`resolution: { high: { min_interval: … } }`) or narrow windows bucket
  below the scrape interval and every rate on the page goes blank. Applies to
  `@expr/paired_query` sparklines too.
- **Promote a trap-shaped metric to a named measure on sight** — a cumulative
  counter in ns, a ratio of two counters, a non-monotonic sum: anywhere an
  inline predicate is cheap to type and yields a wrong number. A reading that
  merely repeats across surfaces earns a name on the second use.

## Counter laws (cumulative sums, `AggregationTemporality = 2`)

- **The exact reading is a per-sample increase** (lag per series, clamped at
  0, plus a born-in-window credit), summed. It is additive at every grain —
  bucketed readings sum to the whole-window reading. A per-bucket `max − min`
  drops every step that crosses a bucket boundary.
- **A non-monotonic cumulative sum is a level, not a counter** — and they are
  common (`system.memory.usage`, `jvm.memory.used`, `process.threads`).
  Summing "increments" of a random walk accumulates without bound (196 GB
  reported against a 16.7 GB truth).
- **A counter reset makes `max − min` wrong in either direction** — `min`
  lands post-reset, `max` pre-reset, and the `greatest(0., …)` clamp can never
  fire (`max ≥ min` always). Resets are not rare; `accumulation_start`
  (`StartTimeUnix`) is the reset signal.
- **Credit a series born inside the window with its full value** — a
  cumulative series observed once has `max − min = 0`, so ephemeral series
  (browser sessions, short-lived processes) vanish from totals.
- **The series key must include the emitter**, not just the attribute you
  break down by. Keying on attributes alone merges every emitter's copy of a
  series (measured up to 4.1× under-reported), and a recycled identifier (PIDs
  reuse within hours) reads a restart as a reset.
- **A series-pinned delta (`greatest(0., max(V) − min(V))`) is correct only
  when the group pins exactly one series.** Across instances it reads the
  spread _between_ instances, not the increase over time — it inflates with
  replica count and is exact at one replica, so it passes every
  single-instance test.
- **`deltaSum` is not the reset-safe fix.** It is order-dependent, and a
  parallel `GROUP BY` guarantees no row order — measured wildly wrong on
  shuffled input; `deltaSumTimestamp` does not rescue it. The only
  order-independent hand form sorts inside the aggregate
  (`arraySort` over `groupArray((ts, Value))` tuples), which materializes
  every sample per group.

## Level laws

- **`argMaxIf(V, t, cond)` reads one arbitrary series** unless the `group_by`
  pins one. Right in a per-entity row; wrong in a fleet KPI — and a ratio of
  two `argMaxIf`s picks its rows independently, so it can straddle two series.
- **Fleet level (latest per series, summed), one pass, no sort:**

  ```sql
  arraySum(arrayMap(x -> x.2, mapValues(maxMapIf(map(SeriesKey, (t, V)), cond))))
  ```

  The cost is the key, not the aggregate: narrow `SeriesKey` to the map
  subscripts that identify the emitter (a whole `ResourceAttributes` key read
  7× the bytes) — but verify those subscripts are populated first; a key most
  rows leave empty collapses distinct series into one. A series that stopped
  reporting earlier in the window still contributes its last reading (over
  24 hours, 294 pods read "not running" when 4 existed). For a current count
  or total, group by series in an inner query and keep the series whose last
  sample is near the newest one:
  `max(t) >= max(max(t)) OVER () - INTERVAL 5 MINUTE`.

- **Never sum per-series maxima for a level total** — non-simultaneous maxima
  over-count (75 GB of RAM reported on a 64 GiB machine), and a churning
  series key (instance ids, pod names, PIDs) multiplies the error by how many
  processes _ever ran_ in the window. Snapshot instead: fold each scrape with
  `sumMap` keyed by timestamp, then read the latest —
  `arrayElement(mapValues(sumMap(map(<ts>, V))), -1)` — or the window's peak —
  `arrayMax(mapValues(sumMap(…)))`. The `mapValues` is load-bearing:
  `arrayElement(sumMap(…), -1)` is a Map key lookup for key −1 and silently
  returns 0. Snapshot forms require timestamp-aligned scrapes — confirm with
  `uniqExact(<instance>) … GROUP BY <ts>`: `1` means each timestamp holds one
  series and the "total" is one instance. A scraper that timestamps each
  series as it reads it can give one scrape multiple timestamps. For a
  `DateTime64` column, key by whole second with `toDateTime(<ts>, 'UTC')` and
  count timestamps per scrape interval. A scrape that crosses a second
  boundary still splits into partial totals that read low; this occurred in
  0.23% of hostmetrics 0.160.0 process scrapes on the demo. A rollup that
  stores the `sumMap` state can serve these snapshot readings without the
  series key among its dimensions. The rollup requires the time zone argument
  to `toDateTime`.
- **Filter the masking sentinel out of a map fold whose combine is not `sum`**
  (`mapFilter((k, v) -> k != 0, …)`) — the sentinel key is a member, and
  `avg`/`min` count it. Only `sum` is immune.

## Rate laws

- **A rate divides each series' rise by that series' own elapsed time, then
  sums per-series rates.** The group's rise over the group's span is wrong
  twice: a bucket's rise spans one more sample interval than it contains
  (2× at a two-sample bucket), and a series present for part of the span
  reads proportionally low (short-lived series measured 7–40× low). Fold per
  series inside one aggregate — two maps over the same key, divided
  elementwise.
- **Divide by the observed sample span** (first→last timestamp in the group),
  never by `_time_grain`. A single-sample group yields NULL — an honest gap,
  not a fake zero. Caveat: a cross-series map delta whose group spans several
  series has a non-null span even when each series contributed one sample —
  those render false zeros, so emitter cadence must be ≤ half the finest
  bucket width (see the `min_interval` floor above).
- **Filter and group a whole-window rate by series expressions only.** When
  the query's `where` and every `group_by` expression are constant across a
  series (the rule above), each group holds whole epochs, and a cumulative
  `rate` reads each epoch's first and last sample instead of every step: no
  `lagInFrame`, no sort. The compiler resolves output aliases to their
  expressions before checking constancy. A `_time_bucket`, a positional
  `GROUP BY`, or any expression that can change within a series keeps the
  per-step window (measured 4.5 s against 3.0 s CPU on the host top-processes
  table). The epoch form assumes a cumulative counter never
  decreases within one `accumulation_start`; a counter that does reads its
  epoch's net rise clamped at 0, so probe a new counter for in-epoch
  decreases before grouping its rate this way. Keep a rate's counter `value`
  non-nullable: the epoch form skips a NULL sample, while the per-step form
  drops the rise across it, so the two forms of the same query disagree.
- **A counter's readings are additive across buckets; a rate's are not.**
  Summing per-bucket rates is meaningless; averaging them is not the window's
  rate. A summed rate is also not what a fleet consumed: each series counts at
  its rate while alive, so series that replace each other inside a bucket add
  up. Read fleet consumption (cores, cost) as the counter over `_time_grain` —
  a bucket with 24 pod starts read 2.48 cores as a rate and 1.09 as the
  counter.
- **`sum` over a nullable argument returns NULL for an empty group**, and NULL
  annihilates anything it is added to. Keep lag arguments non-nullable with
  `ifNull(Prev, v)` — which also makes a series' first sample contribute 0.

## Histogram laws

- **Read a histogram with a `distribution` measure.** It removes the ladder
  trap: hand-written `sumForEach` pads (never refuses) bucket arrays of
  different lengths, silently folding mixed ladders. Two limits are inherent
  to bucketed histograms and survive the measure: the overflow bucket has no
  upper edge (a quantile landing there can only read the highest bound), and
  in-bucket interpolation is never finer than the ladder.
- **`quantilePrometheusHistogram(level)(bound, cumulative)` is the native
  cross-check** — it takes one row per bucket, bounds ending `+Inf`, counts
  cumulative across buckets. It validates an interpolation to high precision,
  but says nothing about temporality: fed undelta'd cumulative counters it
  returns a lifetime-to-date quantile.
- **Cumulative histograms: delta `Sum`/`Count` per series before any ratio.**
  `sum(Sum) / sum(Count)` is the lifetime average in a dimensionally-plausible
  disguise (measured −19%…+113% per bucket vs the window average). Use
  `(max(Sum) − min(Sum)) / (max(Count) − min(Count))` per series; delta
  temporality may be summed directly. Verify temporality on live data.

## Numeric type traps

- **`greatest(0., <integer delta>)` throws** — integer subtraction yields
  `Int64`, illegal beside `Float64`. `toFloat64` the value. And `greatest` skips
  a NULL argument (`least_greatest_legacy_null_behavior = 0`, the default), so
  `greatest(0., NULL)` reads `0`: guard the whole step, not just the lag.
- **Don't wrap count-ish aggregates in `toUInt32(…)`** — the client reads a
  `UInt64` column as an exact `bigint` with no conversion cost, and `toUInt32`
  truncates silently above 4.29e9 (`toUInt32(5000000000)` is `705032704`).
- **Hash a wide series key with `cityHash64`** — the key is hashed per row and
  a `ResourceAttributes`-sized key is not free (cityHash ~2× cheaper than
  sipHash at that width). Don't size this from an isolated
  `SELECT hash(…)` — column pruning makes every variant read ~1 ms. `Map`
  argument order is hash-significant; a materialized key column removes the
  question.
- **`-Map` combinators are general** (`avgMap`, not just `sumMap`/`maxMap`) —
  a per-series mean in one pass where a plain `avg(V)` weights each series by
  how often it reports. They don't fold twice, so unlike `sum`/`max`/`min` —
  distributing folds where the key drops out and a plain aggregate over the
  raw rows is already right — `avg` cannot drop the key.
