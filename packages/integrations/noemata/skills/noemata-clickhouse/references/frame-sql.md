# SQL in frames: mechanics and failure modes

The rules for writing SQL inside views and `@expr/*` queries, with the error
each mistake produces. The authoring model is in the docs
(`@frames/@noemata/docs/frames/views.md` and
`pages/expressions/queries.md`); results that go wrong _without_ an error are in
[correctness.md](correctness.md).

Frame SQL is never executed by static validation — a mistake below surfaces
when the query runs. Render changed query logic with `noemata run <frame-id>`
or `noemata test`.

## Views, aliases, and filter scoping

- View `tables` are keyed by CTE alias; the physical table is the `from`
  field inside the `{ "table": … }` / `{ "timeseries": … }` variant, and it
  defaults to the alias. One physical table can back several
  differently-filtered aliases. Each alias comes from one import or one local
  entry; a second entry that gives the same alias → `duplicate_table`.
- A view table's `from` can contain a tagged query level, such as
  `{ "query": { "from": "system.part_log", "left_join": { "from": {
"unbound_query": { "select": …, "from": "system.parts", "group_by": … } },
"as": "ap", "using": [...] } } }`. The level joins or nests physical
  tables, and its root `from` resolves alias-first. The view's CTE selects `*`
  from the resulting relation; shared unqualified names resolve to the root.
  `query` levels use the reading query's window and transform, which
  `_time_start` and `_time_end` expose; a `timerange.transform` on the level
  replaces the inherited one. A text level must parse as a statement.
  `unbound_query` levels use no inherited window and read current state.
  `range_query` and `timeseries_query` are rejected. A root derives from a
  sibling alias only when every level down to it is structured and has no
  `select` or `group_by`. Join targets, nested levels, and CTEs must name
  physical tables; a view alias there fails with `alias_in_tagged_from`. The
  view's time range filters joined rows in the CTE `WHERE`. Bound a large
  `query` join target with `_time_start` and `_time_end`. Tables with tagged
  `from` clauses cannot host stored columns, projections, or rollups.
- A plain `from` names one table; a join or `(SELECT …)` written as text there
  is a syntax error. Put lookup data in its own view table and join that table
  in the reading's structured query (`@expr/query` or a detection's `from`).
  A query can use one join key, which accepts one target or a list of targets.
  The `@clickhouse` pack's `merge_backlog_growth` joins `host_parts`,
  `host_tables`, and `host_merge_tree_settings` onto `part_events`. Give joined
  columns names distinct from the view's aggregate scalars, because referencing
  a scalar name also compiles that scalar into the statement's `WITH`.
- Shipped packs bind semantic aliases (`traces`, `logs`, `metrics_*`) over the
  physical `otel_*` tables, so a physical name always means the raw table.
- **An unscoped filter lands in every view table's `WHERE`.** A predicate on a
  column only one alias has compiles into aliases that lack it — `Unknown
identifier` on whichever panel reads them, not on the control that committed
  it. Scope filters whose column isn't shared: `@block/field_filter` / `facet`
  / `search` / `filter_bar` take `table`, a plot `brush.filter` takes
  `tables`. Naming an alias the view doesn't define →
  `Filter scoped to unknown table identifier(s)`.
- **An output alias may reuse a view scalar's name; the query's definition
  wins.** The compiler places the query under the view's `WITH` as a derived
  table, so `{ "Cost": "Cost * 2" }` binds the query's own `Cost`, every
  reference in that query (an `order_by`, a `where`, another select item)
  reads it, and the view's `Cost` is not emitted. A bare reference (`"Cost"`)
  reads the view scalar; `{ "Cost": "Cost" }` is `Cost AS Cost` and reads it
  unchanged.
- **An `imports` layer cannot redefine an upstream scalar** — same name with a
  different expression → `ConflictingCommonExpressionError`. Define a fresh
  name in the derived view. Composed joins also reject conflicting aggregate
  scalars under one output name; alias the stream's reading before composing
  the join when its sibling defines a different reading under that name.
- **A scalar declared in a derived table's own `with` is in scope for that
  alias only.** `@opentelemetry/views/traces` puts `DbStatement` on `db_calls`
  (`from: traces`, `where: IsDbCall`), not on `traces`, so selecting it
  `from: "traces"` compiles a `WITH` that never defines it and ClickHouse
  reports `Unknown expression identifier`. Query the alias that declares the
  scalar. That alias inherits the parent's scalars, so the rest of the select
  still resolves, and a view importing the base inherits the alias too.

## Naming in SELECT and GROUP BY

- Select existing fields and measures by their declared names. Use block or
  scalar titles for display labels. Keep output aliases for computations,
  conflicting joined readings, and shared output contracts across reusable
  blocks or switchable expressions.
- Name event and entity counts with a singular noun followed by `Count`
  (`FailedRunCount`, `ErrorCount`, `SessionCount`). Reserve collection names
  for collections; use `Rate` or `Share` for rates and ratios.
- After renaming an output, update plot channels, table and KPI columns,
  imported blocks, context consumers, deferred join keys, workflow expressions,
  and drawer parameters. Give deferred readings distinct names when their
  meaning differs from a host column. Preserve timestamp functions that
  convert types, precision, or units when simplifying projections.
- **`SELECT *` excludes MATERIALIZED / ALIAS / EPHEMERAL columns.** They
  resolve only when referenced explicitly against the physical table; a view
  scalar may read one (scalars evaluate against the physical table). In raw
  SQL, referencing a materialized column above a `SELECT *` derived table →
  `UNKNOWN_IDENTIFIER` — select it explicitly in the inner query.
- **`system.metric_log` columns depend on the server version.** A reference
  to a missing column fails with `UNKNOWN_IDENTIFIER`. Read a version-
  dependent column in a `nullable: true` counter as
  `arrayElementOrNull([COLUMNS('^<column>$')], 1)`, which is NULL when the
  column is absent. A level cannot be nullable, so read its column as
  `arraySum([0, COLUMNS('^<column>$')])`, which is 0 when absent. The
  `@clickhouse` metrics view uses both forms for columns added in 26.7 and
  26.10.
- **A `group_by` dimension must reference a select alias.** A bare-string
  dimension not in the `select` becomes a phantom column named by the
  expression verbatim, which a chart then reads as a series of one empty
  value. Select the dimension under an alias, group by the alias.
- **An unaliased aggregate has no name.** `ORDER BY "count()"` → `Unknown
expression identifier` — quoting makes it an identifier lookup. Alias the
  aggregate, or repeat the expression (`ORDER BY count() DESC`). A generated
  clause must spell a value exactly as the `select` spelled it;
  `{ column: 'DESC' }` dict sorts quote, so they only work on real columns.
- **Plot channels are read back by spelled text.** ClickHouse renames
  `count(*)` → `count()`, which then binds to nothing —
  `MarkColumnNotFoundError` at render, naming the channel and the columns the
  source did yield. Select declared measures by name. Alias computed measures
  (`{ as: { RequestCount: "count(*)" } }`, `y: "RequestCount"`).
- **A value string is SQL; `{ "identifier": "…" }` is one name** (detail:
  `@frames/@noemata/docs/pages/expressions/queries.md`). An
  auto-projected dimension is named by the database — `SELECT a.x, b.x`
  yields `x` and `b.x` — so project dimensions yourself rather than
  predicting the name. Output names live under `as`, so a bare object in a
  select item is always a value expression and no name is reserved.

## Parameter binding

- **Bind URL, control, and query-result values as `{name:Type}`** from a
  context entry (`"top_host": { "@expr/get": "hosts.HostName" }`). A query
  rejects `@expr/handlebars` and `@expr/cel` in `select`, `where`,
  `group_by`, `order_by`, and a paired query's `background`
  (`sql_text_interpolation`): they insert values into SQL text unescaped.
- `{x:String}` HTTP params are C-style unescaped (`\t`→tab, `\n`→newline,
  `\\`→`\`), so `\` cannot be a byte-transparent escape char in a bound value.
  Bare `{`/`}` are transparent.
- Keyword-named placeholders (`{by:String}`, `{limit:…}`) and parameterized
  types (`{p:Array(String)}`) bind fine.
- **Never write a `{k: v}` map literal in SQL Noemata will scan** — braces are
  the placeholder grammar. Use the `map(k, v, …)` function form.

## Parser traps

- A clause keyword (`sample`, `final`, `prewhere`, `format`) can only be a
  column alias with an explicit `AS` — `any(x) sample` parses as the `SAMPLE`
  clause and errors at the following `FROM`.
- ClickHouse rejects `groupArray(value ORDER BY sort_key)`. Collect tuples,
  sort the array, then project the value:
  `arrayMap(item -> tupleElement(item, 2), arrayReverseSort(groupArray((sort_key, value))))`.
  For persistent set identities, hash sorted tuples directly; unsorted
  `groupArray` depends on row order, and concatenated strings lose field boundaries.
- `LIMIT n WITH TIES` and `ORDER BY … NULLS FIRST|LAST` are refused rather
  than silently dropped; the compiler falls back to a wrapping CTE where your
  SQL reaches ClickHouse verbatim.
- A window function at the view-table query level forces analysis of every
  hoisted aggregate alias (unknown-column errors) — put windows one subquery
  level up.
- **An unresolvable `FROM` surfaces as an unknown column**: when the relation
  can't resolve, `*` can't expand, and ClickHouse reports the first column it
  can't identify. Read the `FROM` at the end of the echoed scope before
  auditing expressions.

## Nested types in results (Arrow)

Query results reach the app over Arrow:

- Named tuples keep field names; anonymous `tuple(1,2)` gets positional string
  names. Maps read back as arrays of `[k, v]` pairs. Non-nullable numeric
  arrays arrive as typed arrays.
- **The app cannot read `JSON` or `Dynamic` values.** ClickHouse 26.10 writes
  them to Arrow as the `clickhouse.opaque` extension type, which the app does
  not decode. Cast in the SELECT: `toString(j)` or `CAST(j.a, 'Int64')`. A
  JSON subcolumn such as `j.a` is `Dynamic`, so cast it too. `Variant` itself
  serializes out as an Arrow dense Union, but nothing maps a Union back in —
  a Variant-bearing result fails when reused as a `from:`. `if`, `CASE`, and
  `coalesce` return `Variant` when their branches have no common supertype,
  such as `DateTime64` and `UInt32`. Convert each branch to one type, for
  example with `toDateTime64(x, 3)`.
- Nested results compose: a result carrying `Tuple`/`Array`/`Map` columns can
  be another query's `from:` — they cross back into ClickHouse with the same
  types.
- `tupleElement(t,'fg')` re-normalizes into the column name — alias any
  tuple-field read that something downstream looks up by name.
