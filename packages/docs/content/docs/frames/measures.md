---
title: 'Measures'
description: 'Declare what a metric reading is — a counter, a level, a rate — and let the compiler derive SQL that is exact at every time grain.'
---

Metrics need signal-specific SQL. A counter reports its increase. A gauge reports its latest value or a chosen aggregate across series. A rate divides each series' increase by elapsed time. A **measure** declares the reading; the engine derives the SQL for the query's time grain.

```json
{
  "with": {
    "NetRxBytes": {
      "counter": {
        "value": "Value",
        "temporality": "cumulative",
        "where": "MetricName = 'system.network.io' AND Direction = 'receive'",
        "title": "Received",
        "format": "bytes"
      }
    },
    "NetRxRate": { "rate": { "of": "NetRxBytes", "title": "Received / s", "format": "bytes" } }
  }
}
```

`NetRxBytes` is now an ordinary view scalar: select it, group by anything, put it in a stat and a plot on the same page. A counter's per-bucket readings **sum to the reading of the whole window**, so a chart and a KPI over one agree.

`noemata test` and online validation check schemas and render frames. They do not scan raw series to verify identity, monotonicity, or `nullable: false`. Verify source guarantees against the measure's selected rows before declaring them; a clean sample cannot prove a guarantee for all data.

## Choose the table shape

Measures that read samples by series belong on a `timeseries` table, which defines each series' identity and timestamp:

```json
{
  "tables": {
    "metrics_sum": {
      "timeseries": {
        "from": "otel_metrics_sum",
        "timestamp": "TimeUnix",
        "identity": ["ServiceName", "ResourceAttributes", "MetricName", "Attributes"],
        "accumulation_start": "StartTimeUnix"
      }
    },
    "parts": {
      "table": { "from": "system.parts", "with": { "Bytes": "sum(bytes_on_disk)" } }
    }
  }
}
```

| field                | means                                                                         |
| -------------------- | ----------------------------------------------------------------------------- |
| `from`               | the physical table (or a sibling alias to derive from). Defaults to the alias |
| `timestamp`          | the sample's own time — what orders the samples of one series                 |
| `identity`           | what makes two rows samples of the same series                                |
| `accumulation_start` | when the series began accumulating. Optional; see resets below                |
| `descriptive`        | what describes a series without keying it. Optional; see below                |

A plain `table` also accepts delta counters and SLIs. These measures aggregate event rows without a series identity. Cumulative counters, rates, levels, and distributions require a `timeseries` declaration.

**A `timeseries` either declares a series or extends one.** Which it is follows from `from`, and so does what it has to state:

| `from`                    | means                                         | `identity` / `timestamp` |
| ------------------------- | --------------------------------------------- | ------------------------ |
| a table name, or omitted  | declare a series over those rows              | **required**             |
| `{ "extend": "<alias>" }` | take that alias's shape and change some of it | optional, inherited      |

```json
{
  "host_metrics": {
    "timeseries": {
      "from": { "extend": "metrics_sum" },
      "identity": ["ServiceName", "HostName", "MetricName", "Attributes"]
    }
  }
}
```

`extend` inherits `timestamp`, `identity` and `accumulation_start` field-wise, so narrowing a stream you imported is one line rather than a copy that drifts from the pack that owns it. **Anything you do state overrides the inherited one** — including `timestamp`, for a stream ordered on a different column. It names a **new alias** rather than an override: `metrics_sum` keeps its own shape and a query picks which it reads. Because it says the target is an alias, a name the view doesn't define is an error rather than a physical table nobody has.

A bare `from` naming a sibling alias still reads that alias's rows, but declares a series from scratch — so it states its own `identity` and `timestamp`, and inherits nothing. A plain `table` derived from a `timeseries` inherits the shape unchanged.

**Keep the emitter in `identity`.** Two hosts' `en0` are different series. Keying on the attributes alone merges them, and every reading taken across more than one emitter under-reports — measured at up to 4.1x on real data. It also catches identifier reuse: a PID that gets recycled is a new resource, so its counter starts over rather than looking like a reset (70 of 5,159 PIDs were reused inside one six-hour window).

Narrowing `identity` is a claim about the data — "one resource per service" — and it is checkable: if it is false, series merge and every reading falls silently.

**`descriptive` lists dimensions that describe a series without identifying it**, such as a process's executable name next to its PID. The compiler treats each entry as constant within a series. Queries filtered or grouped by a descriptive expression can therefore move filters below measure windows and use the whole-epoch rate calculation (see `rate` below). Keep such a dimension out of `identity`: an `identity` change splits a process that executes a new binary into another accumulation epoch with the same start time. That can count the pre-exec value twice. If a descriptive value changes within a series, a query filtered or grouped by that value drops the counter step across the change. `extend` inherits `descriptive` like `identity`.

```json
{
  "host_processes": {
    "timeseries": {
      "from": { "extend": "metrics_sum" },
      "identity": ["HostName", "ProcessPid", "MetricName", "Attributes"],
      "descriptive": ["ProcessName"]
    }
  }
}
```

**One table is one series shape.** Two shapes over the same rows are two tables. That lets a query partition once, however many measures it selects: measured at 2 sorts / 1 window against 6 / 3 for three measures on separate keys, and 8.6x at six.

**A measure names a metric rather than a shape.** `NetRxBytes` is a measure; "the increase of whatever counter you are looking at" is not. The generic version has to hold for every metric the table can reach, which means trusting a flag rather than naming a known metric — and one emitter that sets `IsMonotonic` on a value that resets (`process.runtime.cpython.gc_count` does) makes it read 150x high with no predicate available to exclude it that keeps it generic.

So the layering runs: a **base view declares the sample shape** — `identity`, `timestamp`, `accumulation_start` — and the **metric's own pack declares the measure** over it. That is why the base `metrics_sum` table of `@opentelemetry/views/metrics_sum` declares no measures, while `@opentelemetry/views/hosts` names `NetRxBytesDelta`, `CpuBusySecsDelta` and `MemUsedBytes` on the shape it inherits.

## The kinds

### `counter` — how much it went up

The reading is the increase over the window, taken **per sample against the previous sample of the same series** and clamped at zero.

```json
{
  "counter": {
    "value": "Value",
    "temporality": "cumulative",
    "where": "IsMonotonic AND MetricName = 'system.disk.io'"
  }
}
```

- **`temporality` is required.** `cumulative` samples are running totals, so the reading is their increase; `delta` samples are already increments, which needs no series key and no window at all and lowers to a single `sumIf`. The two readings differ by orders of magnitude, so there is no safe default — and for OTel data the row says which it is, in `AggregationTemporality`.
- **`nullable` defaults to `true` and is allowed on counters only.** Set `false` only when `value` cannot return NULL on the measure's selected rows. This describes the expression, which can introduce NULL even when its source column is non-nullable. Rate rollups require `false` on the source counter.
- **`monotonic` defaults to `false` and is allowed on cumulative counters only.** Set `true` only when cumulative values never decrease within one series and accumulation epoch; resets must change `accumulation_start`. Without an accumulation start, the guarantee covers the whole series. Cumulative rate rollups require this guarantee. These metadata fields control rollup eligibility and do not change the raw reading. Without an accumulation start, a cumulative counter also requires both guarantees to use a rollup. It excludes the first observed sample and does not credit an initial lifetime value.
- **`where` is the only place to narrow a counter.** Filtering the reading afterwards cannot un-count the rows it excluded.
- **Keep `where` to columns `identity` already covers** — a key part, or a subscript of a map key part. Such a predicate is constant across a series, so it selects whole series rather than punching holes in one, and every measure on the table keeps sharing a single partition.
- **Only select rows that can rise.** A value that legitimately falls — memory in use, thread counts, queue depth — has no increase to report, and summing its positive steps reports a figure many times the level it is measuring. Read those as a `level`. (In OTel these are exactly the rows with `IsMonotonic = false`; the spec models them as gauges.)

A series whose accumulation **began inside the window** is credited in full. Observed once, it has no increase, so without that term an ephemeral series vanishes from the reading entirely.

That same term handles resets, because a reset _is_ a new accumulation. The window partitions on the series **and its `accumulation_start`**, so a counter that restarts opens a new partition instead of producing a negative step that clamps to zero and loses everything since. Both need the table's `accumulation_start`; without one, both are dropped.

### `level` — what it was

Each series collapses to one number (`reduce`), and those combine across series (`combine`).

```json
{
  "level": { "value": "Value", "where": "MetricName = 'system.memory.usage'", "combine": "sum" }
}
```

| `reduce`             | one series reads as                         |
| -------------------- | ------------------------------------------- |
| `latest` _(default)_ | its newest sample — the snapshot a gauge is |
| `max` / `min`        | its peak / trough over the window           |
| `sum`                | its samples added up                        |
| `avg`                | its samples averaged                        |

**`combine` is required** — `sum`, `max`, `min`, or `avg`. Combining one series' reading with another's is a modelling decision rather than a default: summing is right for a partitioned total (heap used across pods) and wrong for a shared one (a queue depth every replica reports), and the two are indistinguishable from the schema.

"Total memory" is `latest` × `sum`: the newest reading of each state, added. "Peak RSS across processes" is `max` × `sum`. "The busiest core" is `max` × `max` — and when `reduce` and `combine` are the same **distributing** fold (`sum`, `max`, `min`), the series key drops out entirely and the measure is a single aggregate over the raw rows.

**`avg` × `avg` does not distribute, and that is the point.** A plain average over the rows weights each instance by how often it reports, so an instance scraped twice as often counts twice. Reducing per series first and averaging those readings gives every series one vote. Measured on `nodejs.eventloop.utilization` across 6 instances, the unbiased reading was **2.6× higher** than the average over samples. Use `avg` × `avg` for a sampled gauge — utilization, queue depth, load — where `latest` would swing with wherever the last scrape landed.

A level keys on the series and never on `accumulation_start`: it is what the thing _was_, so splitting a series at a reset would count each epoch's last reading as a separate series.

### `rate` — per second

```json
{ "rate": { "of": "NetRxBytes" } }
```

Each series' own rise divided by **its own** elapsed time, and those per-series rates added up. `of` must name a `counter` measure the same table defines.

A rollup rate requires its source counter to declare `nullable: false`. A cumulative rate also requires `monotonic: true` and the series identity and any declared accumulation start among the rollup dimensions. A delta rate requires the series identity and must be listed under the rollup's `measures`. A cumulative rate reads its counter's stored states, so a rollup that lists the counter also answers the rate when the guarantees hold. A query reads the rate from the rollup only when it groups and filters by dimensions that stay constant within each series, apart from the time bucket. Without the source guarantees, publication refuses the rollup. Verify the guarantees against the selected source data before declaring them; validation does not scan samples to check a claim.

Computing per series is essential. A group almost always holds many series — every device, every process — and a single group-wide division gets it wrong twice: the rise a bucket counts includes the step _into_ the bucket, so it spans one more sample interval than the samples inside the bucket do; and a series present for part of the group's span has its rise divided by the whole span. On real data those cost 2x and 40x respectively.

A NULL sample adds no rise, but the time since the previous sample still counts. For a delta counter, the NULL sample's value is lost. For a cumulative counter, the steps into and out of the NULL sample are lost. Either way the rate reads lower than it would without the NULL.

A series with one sample in the group contributes 0 — there is no elapsed time to divide by. So a bucket narrower than the emitter's scrape interval reads low: **floor the bucket width at twice the scrape interval** (`"resolution": { "high": { "min_interval": { "value": 1, "unit": "minutes" } } }`) so every series has two samples to work with.

Unlike a counter, a rate is not additive across buckets — it is a per-second reading, so summing buckets is meaningless. Averaging them is not the same as the window's own rate either, since the buckets are not equally populated.

A cumulative rate can use each epoch's first and last sample without a window function when every query group contains whole epochs. The table must declare `accumulation_start`, and the query must not group by `_time_bucket`. Its `where` and each `group_by` expression must be constant across each epoch. They can use `identity` and `descriptive` expressions, `accumulation_start`, literals, parameters, and deterministic functions of those values. An identity expression that names a whole map column also makes its keys constant. For example, if `HostName` reads `ResourceAttributes['host.name']`, another key such as `ResourceAttributes['process.executable.name']` can change within the series.

The first-and-last calculation matches the per-step reading when the counter does not decrease within an epoch and `value` never returns NULL. The epoch form skips NULL samples. The per-step form loses the rise across a NULL sample but still counts its elapsed time, so it reads lower. The OTel ClickHouse exporter declares its value columns non-nullable, but a measure's `value` expression can still return NULL, for example `toFloat64OrNull(LogAttributes['bytes'])`. Filter and group a top-N table by series expressions such as `MetricName`, host, or a process name declared in `identity` or `descriptive`. Filtering by `Value` selects the per-step form.

### `sli` — service-level indicator

An `sli` measure references two counter measures on the same table: `good` counts successful events and `total` counts all eligible events. Declare both counters over the same population, with good events a subset of the total. The compiler validates the references; it cannot prove that the source counts describe the same population.

```json
{
  "tables": {
    "requests": {
      "table": {
        "from": "request_events",
        "timestamp": "Timestamp",
        "with": {
          "GoodRequests": {
            "counter": { "value": "1", "where": "IsSuccessful", "temporality": "delta" }
          },
          "Requests": { "counter": { "value": "1", "temporality": "delta" } },
          "Availability": { "sli": { "good": "GoodRequests", "total": "Requests" } }
        }
      }
    }
  }
}
```

Select `Availability` to read a Float64 fraction from 0 to 1. The query aggregates both counters before dividing; it never averages bucket percentages. Zero totals, negative counts, nonfinite counts, and good counts above the total produce NULL. Count comparisons retain the aggregated counters' numeric types. An SLI declares no objective or evaluation window. A burn-rate detector references the SLI by name and supplies its objective and window.

On a `timeseries` table, SLI components may reference cumulative counters. Each counter retains its declared identity, epoch, and temporality semantics. A rollup naming an SLI stores its component states. A query that names the SLI reads those states when it groups and filters by the rollup's dimensions; for cumulative counters, those dimensions stay constant within each series ([How queries read resources](../accelerators/database-resources.md#how-queries-read-resources)).

### `distribution` — the shape of the observations

A histogram point carries a fixed ladder of buckets. **`distribution` declares the shape and is not itself selectable.** Point readings at it by name and select those.

```json
{
  "with": {
    "Latency": {
      "distribution": {
        "buckets": "BucketCounts",
        "bounds": "ExplicitBounds",
        "sum": "Sum",
        "min": "Min",
        "max": "Max",
        "temporality": "cumulative",
        "where": "MetricName = 'http.server.duration'"
      }
    },
    "LatencyP95": { "quantile": { "of": "Latency", "at": 0.95, "format": { "duration": {} } } },
    "LatencyMean": { "mean": { "of": "Latency" } },
    "RequestCount": { "observations": { "of": "Latency" } }
  }
}
```

| reading               | is                                         | needs         |
| --------------------- | ------------------------------------------ | ------------- |
| `quantile` (`at`)     | interpolated inside the bucket it lands in | —             |
| `observations`        | how many were recorded                     | —             |
| `mean`                | their total over their count               | `sum`         |
| `minimum` / `maximum` | the smallest / largest the points reported | `min` / `max` |

Declaring it once makes the readings cheap: a p50, a p95 and a p99 over one distribution cost **one** fold of the bucket arrays rather than three. `observations` needs no column — the data model defines the buckets as summing to the count, and they do (verified equal to an independent `max − min` reading on live data, 2,274 either way).

`temporality` is required for the same reason a counter needs it: `cumulative` buckets are running totals, so the reading is their per-series increase — the counter's arithmetic applied elementwise to an array.

**A distribution must select exactly one metric.** The fold adds bucket arrays elementwise, and two metrics with different ladders have nothing meaningful to add. ClickHouse **pads rather than refusing** — summing a 16-bucket ladder into a 23-bucket one — so a loose `where` is a silently wrong answer rather than an error. A `quantile` refuses (reads NULL) when it sees more than one ladder, but keep the `where` to one metric and don't rely on that.

Two things a quantile can only approximate, both inherent to bucketed histograms: it interpolates **linearly** inside a bucket, so it is never finer than the ladder; and a quantile landing in the overflow bucket above the highest bound reads that bound, because nothing above it was recorded.

## Check the claims against your data

A measure is a set of assertions about a stream, and every one of them can be false while the frame renders perfectly — the reading is a number either way, just the wrong one. Nothing catches these for you, so check them once when you declare a measure, and again when an emitter changes.

Each check below is one query against the table the measure is declared on. `<identity>` is that table's `identity` list, `<ts>` its `timestamp`, `<start>` its `accumulation_start`, and `<where>` the measure's own predicate.

**Is `identity` really what makes a series?** A series cannot hold two samples at one instant, so a group with more than one row is two series merged — every reading taken across the pair under-reports.

```sql
SELECT countIf(n > 1) AS merged, count() AS groups
FROM (SELECT count() AS n FROM <table> WHERE <where> GROUP BY <identity>, <ts>)
```

Narrowing is a claim, and the answer depends on scope: keying the OTel sums on `ServiceName, HostName, MetricName, Attributes` merged 1,440 of 843,202 groups across a whole deployment, and **0** of 678,917 once scoped to a single emitter's service.

**Does the counter's value only rise?** Take rise against fall _within one accumulation epoch_, so a genuine reset — which opens a new epoch — is not counted as a fall.

```sql
SELECT sum(if(Value > Prev, Value - Prev, 0)) AS rise,
       sum(if(Value < Prev, Prev - Value, 0)) AS fall
FROM (SELECT Value, lagInFrame(toNullable(Value))
        OVER (PARTITION BY cityHash64(<identity>, <start>) ORDER BY <ts>) AS Prev
      FROM <table> WHERE <where>)
```

The two populations are nine orders of magnitude apart, so any bound in between works: measured over 1h of live OTel sums, non-monotonic metrics gave `fall/rise` of **0.911** and monotonic ones **1e-9**.

**Don't trust a monotonicity flag the emitter sets.** `process.runtime.cpython.gc_count` declares itself monotonic while reporting the current per-generation counts, which drop to zero on every collection — measured falling 27,981 against a rise of 27,769 over 3h, a counter reading ~150x the real increase. It was the only such metric of 170, and it is invisible in aggregate: against the whole table's rise those same falls read 1e-9. Probe the measure's own rows.

**Is `temporality` the right way round?** A cumulative series accumulates against one start; a delta point carries its own.

```sql
SELECT countIf(starts = samples) AS delta_shaped, countIf(starts = 1) AS cumulative_shaped, count() AS series
FROM (SELECT count() AS samples, uniqExact(<start>) AS starts
      FROM <table> WHERE <where> GROUP BY <identity> HAVING count() > 1)
```

Measured over the same window, all 10,586 cumulative series had exactly one start and all 59 delta series had one per sample — nothing sat between the two, so a mixed answer means the source mixes both, which is two measures rather than one.

## What you get back

A measure expands into ordinary view scalars, so the reading and its supporting scalars both show up in completion and in a `SELECT *`:

| name                | is                                                        |
| ------------------- | --------------------------------------------------------- |
| `X`                 | the reading                                               |
| `_series_key`       | the series a row belongs to, as one hash                  |
| `_series_epoch`     | the series **and** its accumulation epoch, for cumulative |
| `_epoch_prev_time`  | the previous sample's time within the epoch               |
| `_series_prev_time` | the previous sample's time within the series              |
| `XPrev`             | the previous sample's value — the only per-measure helper |

The `_series_*` scalars are shared by every measure on the table, so however many a query selects it sorts the partition once. Read `X`; the rest are supporting scalars, and a query that reaches none of them costs nothing — the compiler prunes what a query doesn't reference.

The compiler narrows the **scan** to the rows selected measures need by adding the union of their `where` clauses to the table predicate. On live data, this has reduced rows by 8.4x and CPU by 21x. A filter after a measure's reading cannot prune the scan, so use the measure's `where` clause to narrow its input. A scalar that combines measures inherits their scopes. For example, `CpuSecs` combines a cumulative and a delta counter and narrows the scan as both measures do.

A query's `where` clause also narrows the scan. For a counter or rate with a window function in the table scan, each conjunct that is constant across the series moves below the window. An `IN` conjunct can move when its left side is constant across the series and its subquery reads a view table only through a separate query level. For example, a nested subquery can read one view table in its `FROM`. The subquery can read an earlier query `WITH` entry. A measure's `where` clause follows the same rule: conjuncts that can change within a series stay in the aggregate, and other conjuncts narrow the scan.

The compiler does not narrow a measure that reads every row or a query that projects `*`. A predicate over a text-indexed column on `otel_logs` (the attribute maps, `Body`, or `TraceId`) stays inside the aggregate. ClickHouse reads that predicate from the index before choosing a projection. Narrowing the scan by that predicate would make every table projection unavailable.

**Narrowing the scan drops the groups it empties.** A `GROUP BY` returns only the keys its scan still has rows for, so a query selecting `MemUsedBytes` leaves out a host that reports no memory metric. That is the honest reading: the `-If` aggregates behind a measure return `0` for an empty selection, so the alternative is a host listed at 0 bytes used, which it never reported.

Only measure scopes can remove empty groups without changing a reading. A query-authored `-If` aggregate such as `countIf(Status = 'ERROR')` returns 0 for a service with no errors, so its filter cannot narrow a grouping query. The same rule applies to a plain SQL aggregate scalar such as `"ErrorCount": "countIf(IsError)"`. A plain SQL scalar that combines measures and calls no aggregate of its own, such as `"CpuBusyShare": "CpuCoresUsed / nullif(CoresLogical, 0)"`, narrows like the measures it reads. `SELECT DISTINCT` folds rows like `GROUP BY`. A query that folds no rows can narrow by every source of predicates because narrowing does not remove a result row.

**A folding query pushes only the conjuncts of a measure's `where` that can skip part of the scan.** `MetricName = 'codex.tool.call' AND Attributes['success'] != 'true'` narrows to the metric alone. The second half reads a value out of a map without matching it, and an index over a map's values answers which parts hold a given value and nothing about which parts hold some other value — so it skips nothing, while it would empty every group whose calls all passed. A tool with no failures now reads 0, over the same data.

Two shapes are pushed, and everything else is left inside the aggregate:

- **A conjunct that reads its columns whole** — named outright (`Device != 'lo'`) or through a call over one (`toStartOfFiveMinutes(Timestamp) >= …`, the shape a sort key takes). These can match the table's key or an index expression however they compare.
- **A positive match on a value read out of a column** — `Attributes['decision'] IN ('denied', 'deny')`, answered by the map's value index.

So `!=`, `NOT IN`, `NOT LIKE`, `LIKE`, `NOT BETWEEN` and `IS NOT NULL` over a map lookup all stay in the aggregate and keep their groups. The list is what gets pushed rather than what gets held back, so a spelling nothing here covers widens the scan instead of dropping rows.

To prune a folding query by a predicate that is not a measure's, **write it in the query's own `where`** (or in a [derived table](views.md#derived-tables-split-one-stream-into-sub-views), for a scope a whole family of panels shares). That prunes the scan exactly as narrowing would, and it states that the groups it empties should be gone.
