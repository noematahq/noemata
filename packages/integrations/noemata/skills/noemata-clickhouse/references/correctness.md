# Query correctness

The ways a result goes **silently** wrong: the query runs, the panel renders,
the number is not what the data says. Mistakes that fail loudly — schema and
naming errors, parser refusals, binding — are in [frame-sql.md](frame-sql.md).
Metric readings (series identity, windowing, resets, temporality) are the
largest family of silent wrongness and have their own reference,
[measures.md](measures.md); which names exist in the data at all is covered in
[vocabulary.md](vocabulary.md).

Validate changed query logic against real data (`noemata run <frame-id>`,
`noemata test`) and check numbers against an independent truth —
a hand-computed value, a known constant, a second query — not just "it
renders".

## Silent shadowing

View scalars compile to a `WITH` prelude. ClickHouse resolves a `WITH` alias
_inside_ nested and derived subqueries. The alias can shadow a physical column
with the same name. For example, `WITH 42 AS Value SELECT max(Value) FROM
(SELECT Value FROM t LIMIT 5)` returns 42 without an error. The compiler
prevents this capture in single-table queries. A JOIN or query with its own
top-level `WITH` can still expose it:

- **A JOIN, or a query with its own top-level `WITH`, falls open**: every
  table's aggregate scalars promote into one namespace, so a scalar name that
  doubles as a joined table's physical column shadows it. The query then reads
  the scalar instead of the column. Keep scalar names unique across tables you
  JOIN, and
  give join-pipeline outputs fresh names at every level. Same-named scalars
  with conflicting definitions are rejected at compile time
  (`ConflictingCommonExpressionError`) and identical definitions dedupe to
  one. The compiler does not catch physical-column shadowing.
- **Shadowing includes inherited scalars** — a base view's `with` names are in
  scope even if your frame never mentions them.
- **A `SELECT` alias shadows a same-named input column throughout that
  `SELECT`, including inside aggregates.** In
  `SELECT '<missing>' AS ServiceName, countIf(ServiceName = '')`, `countIf`
  reads the constant and returns 0. Check other expressions before aliasing an
  output with an input column's name.
- **Sibling-CTE capture.** ClickHouse resolves a `WITH <name> AS (…)` inside
  sibling CTE bodies. If one alias is named after a physical table and another
  alias renames that table, a statement that reads both can intersect their
  `WHERE` clauses and return zero rows without an error. This also applies to
  nested subqueries. The compiler rejects the direct case
  (`AliasCapturesPhysicalTableError`), and `noemata validate` warns about the
  shape (`view_alias_captures_physical_table`). Keep each compiled statement
  to one alias from such a pair. Separate panels compile independently.
- **An unscoped filter applies to every view table's `WHERE`.** This includes
  tables whose panels need the full data set. `disable_auto_scope` exempts a
  table from route-parameter auto-scoping only; it does not exempt the table
  from ambient filters. Scope filters with `table` or `tables`. For filters on
  columns that an alias lacks, see [frame-sql.md](frame-sql.md).

## Absence: `''` from maps, defaults from `-If`, NULL-skipping clamps

- **The unmatched side of a JOIN reads the type's default, not NULL.** A
  `LEFT`/`FULL JOIN` fills a missing row's non-`Nullable` columns with `''`
  and `0` unless `join_use_nulls = 1` is set, so `coalesce(l.x, r.x)` picks
  `''` over the real value and `IS NULL` never fires. Test absence on a
  `Nullable` column, or request `"settings": { "clickhouse": { "join_use_nulls": 1 } }`
  on the root query expression. Uploaded scalar columns retain their input nullability.
- **Map access returns `''` for a missing key — never NULL.** In a `coalesce`
  chain a map subscript therefore always terminates it: wrap map reads used in
  fallback chains as `nullif(LogAttributes['k'], '')`.
- **Use `!= ''` only when empty values need to be excluded.** Add
  `anyIf(X, X != '')` (also `argMax` / `groupUniqArrayIf`) when aggregating a
  sparse attribute across a group. Add `WHERE X != ''` to select rows that
  have the attribute and prevent an empty-value group. Omit the check after a
  predicate that already implies presence. Do not use it when `''` is a valid
  value. Count matching rows before choosing:

  ```sql
  SELECT countIf(<pred> AND <attr> = ''), countIf(<pred>) FROM <table> WHERE <scope>
  ```

  Prefer a semantic column (`EventName`, an `Is…` boolean) over an emptiness
  check.

- **`-If` over an empty match set returns the aggregate's default, not NULL** —
  `argMaxIf(Value, TimeUnix, <never true>)` → `0`. A per-entity panel reading
  several metrics with `…If` renders a real-looking `0` for an entity that never
  reported the metric, and a `= 1 / = 2` phase decode maps "no sample" onto
  whichever label owns `0`. Use `…IfOrNull` (or `nullif(…, 0.)`) at per-entity
  sites and in rollups (`sum` skips NULL, so true zero and missing stay
  distinguishable). Count-family aggregates return `0` with `-IfOrNull`
  (`uniqExactIfOrNull`, `countIfOrNull`); put `OrNull` first
  (`uniqExactOrNullIf`, `countOrNullIf`) to read NULL for an empty match. `if()`
  is safe with a NULL condition (treated as false, non-nullable result), so
  NULL-heavy boolean scalars still bucket and `countIf` correctly.
- **`least` / `greatest` skip NULL arguments** (with
  `least_greatest_legacy_null_behavior = 0`, the current default) — a clamp
  returns its own bound when the value is missing: `least(1., NULL)` → `1`, so a
  ratio clamp renders a full progress bar for an entity with no reading. Clamp
  with `if(x > 1., 1., x)` (NULL propagates; ClickHouse CSEs the repeated
  subexpression). `coalesce(least(…), 0)` cannot rescue it — the NULL is already
  gone.
- **`CAST(x AS T)` fails on a NULL; `toT(x)` returns NULL.** Over a `Nullable`
  column, `CAST(x AS String)` and `CAST(x AS Int64)` throw "Cannot convert NULL
  value to non-Nullable type" on the first NULL row. `toString(x)` and
  `toInt64(x)` return `Nullable(String)` and `Nullable(Int64)` instead. Convert
  nullable columns with the `to…` function.

## Data gaps and empty states

- **Dropping `group_by` from an all-aggregate query kills the empty state.**
  No `GROUP BY` → always exactly one row (zeros/NULLs when nothing matched);
  with `GROUP BY` → zero rows. Blocks detect "nothing to show" by row count,
  so a single-entity lookup without its `group_by` renders em-dashes (and any
  `coalesce(…, 'Untitled')` fabricates data) instead of its `empty` message.
  Verify with `SELECT count() FROM (<query>)` against a key that matches
  nothing: `0` means the empty state works.
- **A window is only honest inside retention.** Tables carry TTLs (confirm per
  table with `SHOW CREATE TABLE`). Historical reads need retention covering
  both the window's age and its lookback; include prior-period and seed queries.
  Check actual rows by source and timestamp: a table-wide minimum can belong
  to a different retention class, and TTL deletion may lag. Missing retained
  history must not read as a quiet comparison period. An unbounded or
  "heaviest ever" read means "heaviest within retention"; bound or label it.
- **A gap and a zero are different observations.** Rate and delta readings
  over missing samples should yield NULL (rendered as a gap), not a fabricated
  `0` — the laws are in [measures.md](measures.md).

## Date and display handling (right number, wrong render)

Fix in the view `select`, not the block. These are Arrow/RowBinary-path
symptoms — curl shows the human form, so reproduce in the app:

- Plain `DateTime` renders as Jan 1970 — over the wire it is 4-byte epoch
  _seconds_ and relative-date formatting reads numbers as _milliseconds_.
  Widen: `toDateTime64(col, 3)`. (`DateTime64` columns are fine.) An outer
  query also reads `UInt32` when an `@expr/*` in a `from:` or
  `union_all` slot returns `DateTime`, because the result crosses as an
  external table. `formatDateTime` and date comparisons on that column fail
  with `ILLEGAL_TYPE_OF_ARGUMENT`.
  The collector's ClickHouse exporter (0.157.0 and later) creates metric
  tables with `TimeUnix` and `StartTimeUnix` as `DateTime`; older tables use
  `DateTime64(9)`. Pack queries that return an aggregate of `TimeUnix` wrap
  the aggregate as `toDateTime64(max(TimeUnix), 9)`. For time
  math that accepts both types, use `dateDiff('nanosecond', min(TimeUnix),
max(TimeUnix))` or widen the column before calling `toUnixTimestamp64*`, which
  rejects `DateTime`.
- `formatDateTime` `%f` writes six digits on any `DateTime64(N)`, not `N`
  (with `formatdatetime_f_prints_scale_number_of_digits = 0`, the default).
  For a millisecond-precision ISO shape, clip:
  `substring(formatDateTime(toDateTime64(x, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23) || 'Z'`.
  Matches JS `Date.prototype.toISOString`.
- `{"duration": "<unit>"}` sets the _output_ unit; input defaults to
  milliseconds — a seconds column renders 1000× off without
  `{"duration":{"input":"seconds"}}`.
- `Enum8` renders as its number → `toString(col)`.
- All-zero `bar_y` degrades to a solid block (degenerate y-domain) — use
  `line_y` for usually-zero series.

## The correctness loop

1. Write the query or scalar.
2. Render it live (`noemata run <frame-id>`, `noemata test`).
3. For metrics, check the numbers against a known truth
   ([measures.md](measures.md)).
4. For a hot filter, confirm pruning ([performance.md](performance.md)) — a
   correct result from a full scan is a latent problem.
