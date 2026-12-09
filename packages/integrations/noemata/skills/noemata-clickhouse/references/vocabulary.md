# Vocabulary

Two vocabularies: the ClickHouse idioms worth reaching for, and the names in
the data — which are the emitter's contract, not yours.

## Aggregate combinators

- **`-If`** (`countIf`, `sumIf`, `argMaxIf`) — conditional aggregation without
  a WHERE. Over an empty match set it returns the aggregate's **default**, not
  NULL (`argMaxIf` → `0`) — see `correctness.md` for when that fabricates
  data.
- **`-OrNull`** (`maxIfOrNull`, `avgIfOrNull`) — NULL on no match; the
  per-entity fix for the above. Count-family aggregates still return `0` in the
  `-IfOrNull` order; use `-OrNullIf` (`countOrNullIf`, `uniqExactOrNullIf`).
- **`-Map`** (`sumMap`, `maxMap`, `avgMap`, `minMap` — general over any
  aggregate) — fold per map key in one pass; the basis of per-series
  aggregation without a window function (`measures.md`). Does not fold twice:
  `avgMap` is a per-key mean, not an `avg` of `avg`s.
- **`-ForEach`** (`sumForEach`) — arrays folded elementwise; how histogram
  bucket ladders combine. Pads (never refuses) arrays of different lengths.
- **`-State` / `-Merge`** — partial aggregate states. They cannot cross an
  Arrow external-table boundary, so a state computed in one query can't be
  merged in another Noemata query — use `WITH ROLLUP` for exact whole-set
  aggregates beside per-group ones.
- `argMax(V, t)` / `argMin` — value at the extremum of another column; the
  latest-attribution idiom. `any()` is arbitrary, not "first".
- `quantileTDigest` for latency percentiles at scale;
  `quantilePrometheusHistogram` to cross-check histogram interpolation
  (`measures.md`).
- `deltaSum` — avoid: order-dependent over parallel `GROUP BY`, silently
  wrong (`measures.md`).

## Map idioms

- Subscript returns `''` for a missing key, never NULL (`correctness.md`).
- `mapContains(m, 'k')` probes the map-key bloom index — the pruning lever and
  its traps in `performance.md`.
- `mapKeys` / `mapValues` + `arrayJoin` — enumerate what attributes actually
  exist before filtering on one.
- `mapFilter((k, v) -> …, m)` — drop sentinel keys before folds whose combine
  isn't `sum`.
- `mapSort` costs ~+60% — maps are stored as written and hashes are
  order-sensitive; prefer a materialized key column when order matters.
- Write map literals as `map(k, v, …)` — `{k: v}` collides with the parameter
  grammar (`frame-sql.md`).

## Array idioms

- **Span/link events: one `arrayJoin` over filtered indices.**

  ```sql
  arrayJoin(arrayFilter(i -> Events.Name[i] = 'exception',
                        arrayEnumerate(Events.Name))) AS EventIndex
  -- then: Events.Timestamp[EventIndex], Events.Attributes[EventIndex]['…']
  ```

  One call keeps the parallel arrays correlated through the shared index, and
  filtering the indices means non-matching events never materialize a row.
  Two `arrayJoin` calls in one query cross-product; `has(Events.Name, 'x')`
  in the WHERE only gates whole spans, it prunes nothing per event.

- **`arrayMap(x -> <uses x>, [<expr>])[1]` is ClickHouse's "let"** — a real
  binding where a `WITH` alias is textually inlined; lambdas nest
  (`performance.md`).
- **Order-independent aggregation over samples**: `arraySort` a
  `groupArray((ts, v))` inside the aggregate — the only safe hand-written
  ordered fold, since parallel `GROUP BY` guarantees no row order.
- The array fold/arithmetic functions (`arraySum`, `arrayDifference`,
  `arrayCumSum`) reject `Array(Nullable(T))` — use the lambda form
  (`arraySum(x -> assumeNotNull(x), vals)`); `arrayMax`/`arrayMin` accept it
  and skip NULLs.

## Windows and time

- `lagInFrame(v) OVER (PARTITION BY <series> ORDER BY <ts>)` — the per-sample
  counter delta (`measures.md`). ClickHouse dedupes window specs by _resolved
  expression_: aliases of one key are free, distinct keys each cost a sort.
- A window function cannot sit at the view-table query level — one subquery
  up (`frame-sql.md`).
- `toStartOfInterval` / `toStartOfDay` … for bucketing;
  `fromUnixTimestamp64Milli` for `_time_start`/`_time_end` bounds;
  `toDateTime(intDiv(us_col, 1000000))` to bound a microsecond-epoch PK so it
  prunes (`performance.md`); `toDateTime64(col, 3)` to make a plain
  `DateTime` render correctly in the app.

## The data's vocabulary is data — enumerate it, don't assume it

Metric, span, and attribute names (and enum attribute values) are the
emitter's contract. Three ways a name that "exists" still lies:

- **It was never collected.** Receivers ship part of their catalogue
  `enabled: false`; a predicate on such a name matches nothing on any
  deployment, there are no historical rows to make a `count() > 0` probe
  pass, and the panel renders `—` forever. Before writing
  `MetricName = 'x'`, enumerate what actually arrives, then check the
  receiver's documentation (Default vs Optional metrics, pinned to the
  collector version).
- **It drifted.** A renamed name keeps matching historical rows, so a bare
  count probe passes while the panel is dead for every window a user looks
  at. Enumerate with recency:

  ```sql
  SELECT SpanName, count() c, max(Timestamp) last_seen
  FROM otel_traces WHERE Timestamp > now() - INTERVAL 14 DAY AND <scope>
  GROUP BY SpanName ORDER BY c DESC
  ```

  A `last_seen` that stops mid-window is a rename — grep the emitter for the
  current name.

- **It means something else elsewhere.** Attribute enums differ per OS
  (`system.cpu.time` states on Linux include `wait`/`nice`/`steal`; darwin
  has four) — enumerate per deployment before trusting a negated filter. And
  a name can be a different emitter's, describing a different subject:
  language SDKs write `system.*` metrics from inside containers under the
  _service's_ resource, so read unpinned, a container's cgroup view becomes
  the node's. Pin the emitter (`ServiceName = ''` for a receiver, `ScopeName`
  where finer) — one source per panel.

Don't collect a metric that restates one already collected (a utilization
gauge is its counter divided by itself) — derive it in a view expression.
Collect everything else; the next question is not in today's dashboards.
