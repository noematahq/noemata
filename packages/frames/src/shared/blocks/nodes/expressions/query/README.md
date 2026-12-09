# Query Expressions

Query expressions execute SQL against the database runtime and return a `DataTable`.

## `@expr/query`

Executes a plain SQL query and returns a `DataTable`. Binds to the
surrounding `TimerangeContext` when present and forwards it as
`queryContext.timerange` to the DB runtime. When no `TimerangeContext` is
in scope, the query still runs — the timerange is simply omitted from
`queryContext`. Supports an optional `resolution` for time-bucket
granularity and an optional `timerange.transform` to shift or expand the
queried window.

```json
{ "@expr/query": "SELECT avg(Duration) FROM spans" }
{ "@expr/query": { "sql": "SELECT ...", "resolution": "high" } }
{ "@expr/query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
{ "@expr/query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" }, "timerange": { "transform": { "shift": "previous_period" } } } }
```

## `@expr/unbound_query`

Like `@expr/query`, but **never** reads `TimerangeContext`. Accepts an
explicit `timerange` (start/end) and optional `resolution`. Use it when the
caller wants to control the timerange directly, or run a query that is not
bound to any surrounding range. This is somewhat of a footgun in
context-bound layouts — prefer `@expr/query` unless you have a reason.

```json
{ "@expr/unbound_query": "SELECT avg(Duration) FROM spans" }
{ "@expr/unbound_query": { "sql": "SELECT ...", "parameters": { "limit": 100 } } }
{ "@expr/unbound_query": { "sql": "SELECT ...", "timerange": { "start": 1000, "end": 2000 } } }
{ "@expr/unbound_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
```

## `@expr/paired_query`

Runs one query body as a **foreground** and, optionally, a **background**, and
returns both in a single table. Structured-only — it needs declared `select`
names. Binds to `TimerangeContext` when one is in scope but does not require it;
only a `timerange` background needs a window to shift.

Each metric keeps its authored name. With a background, the result for each
metric contains `foreground` and `background` values. Without a background, the
result matches an ordinary query.

`background` says how the background differs:

- `select` computes a different metric over the same window. Key it by the
  foreground metric's alias.
- `timerange` computes the same metric over a shifted window and runs a second
  query.

A paired query covers one grain, so `resolution` is required. `'none'` returns
one row for the whole window; `'low'` and `'high'` return time buckets. Use
separate queries when a view needs both a whole-window value and a bucketed
series.

```json
{ "@expr/paired_query": { "from": "spans", "select": { "Requests": "count()" }, "resolution": "none", "background": { "select": { "Requests": "countIf(StatusCode = 'Error')" } } } }
{ "@expr/paired_query": { "from": "spans", "select": { "Latency": "quantile(0.95)(Duration)" }, "resolution": "low", "background": { "timerange": { "transform": { "shift": "previous_period" } } } } }
```

The result is a nested pair value. Use `@expr/get` to read its `foreground` or
`background` field. Unpack pair values before using them as the source of
another SQL query; ClickHouse external tables do not accept nested columns.

## `@expr/range_query`

Strict variant of `@expr/query`: same shape and semantics when
`TimerangeContext` is in scope, but **throws** if no context timerange is
set. Use it when downstream behavior actually depends on a real time
window (e.g. range stats) and a missing range should fail loudly rather
than silently produce an unbounded query.

```json
{ "@expr/range_query": "SELECT avg(Duration) FROM spans" }
{ "@expr/range_query": { "sql": "SELECT ...", "resolution": "high" } }
{ "@expr/range_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
```

## `@expr/timeseries_query`

Like `@expr/range_query`, but defaults `resolution` to `'high'`.
`TimerangeContext` is **required** (inherited from `@expr/range_query`).
Bucketing without a range has no meaningful semantics, so the strict
requirement is intentional.

```json
{ "@expr/timeseries_query": "SELECT _time_bucket, avg(Duration) FROM spans GROUP BY _time_bucket" }
{ "@expr/timeseries_query": { "sql": "SELECT ...", "resolution": "low" } }
{ "@expr/timeseries_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" }, "resolution": "high" } }
```

### Time bucketing

Timeseries queries return one row per time bucket and group.

- **Structured input** (`{ from, select, group_by? }`) adds `_time_bucket` to
  `select` and `group_by` when either field does not already include it:

  ```sql
  SELECT _time_bucket, avg(Duration) AS "avg_duration"
  FROM spans
  GROUP BY _time_bucket
  ```

  Existing `_time_bucket` entries are kept. Add other grouping dimensions or
  ordering in the structured query.

- **Raw SQL input** (`string` or `{ sql }`) is passed through unchanged. Include
  `_time_bucket` in `SELECT` and `GROUP BY` when the query should return
  buckets. `GROUP BY ALL` with `SELECT _time_bucket, ...` is a concise form.

The query provides `_time_bucket` when both `resolution` and `timerange` are
set. Structured timeseries queries require a view table with a declared
`timestamp` column.

## Input Types

All four expressions follow a progressive-disclosure pattern:

1. **SQL string** (`QueryText`)
2. **`QueryObject`** — `{ sql, parameters? }` plus optional query options
3. **`StructuredQuery`** — `{ from, select?, where?, group_by?, order_by? }` plus optional options

The options vary by expression type:

| Expression               | Options                                        | TimerangeContext        |
| ------------------------ | ---------------------------------------------- | ----------------------- |
| `@expr/query`            | `resolution`, `timerange.transform`            | Lenient (uses if set)   |
| `@expr/range_query`      | `resolution`, `timerange.transform`            | Required (throws if no) |
| `@expr/unbound_query`    | `resolution`, `timerange` (window + transform) | Ignored                 |
| `@expr/timeseries_query` | `resolution`, `timerange.transform`            | Required (throws if no) |

For `@expr/query`, `@expr/range_query`, and `@expr/timeseries_query`,
the query uses `TimerangeContext` when available. `timerange.transform` shifts
or expands the window using either
`{ "shift": <TimeInterval> | "previous_period" }` or
`{ "expand": <TimeInterval> }`, where a `TimeInterval` is
`{ "value": 15, "unit": "minutes" }`. `previous_period` shifts by the
timerange's `comparison` offset, which the time picker's comparison dropdown
selects; without one, the query reads an empty window.

Set the window under `timerange`. `@expr/unbound_query` accepts an explicit
`timerange.start` and `timerange.end`; provide both or neither. Other query
expressions reject those keys. Unknown keys are validation errors.

## Structured Query

A structured query is a validated alternative to raw SQL. Use `from`, `select`,
`where`, `group_by`, and `order_by` to build a query:

```json
{
  "from": "traces",
  "select": { "x1": "Timestamp", "x2": "Timestamp + Duration" },
  "where": "Duration > 1000",
  "group_by": "ServiceName",
  "order_by": { "all": {} }
}
```

Nested `from` and CTE values can be tagged queries or `@expr/*` expressions.
For example, `{ "query": { ... } }` composes as a SQL subquery. An
`@expr/query` value runs before the outer query and can return table data or a relation.

A `limit` may be an expression that resolves to a number, a `[limit, offset]`
tuple, or an object with `limit` and `offset` fields. Other values raise
`InvalidLimitValueError`.

### Union levels

A level with `union_all` combines two or more arms with `UNION ALL`. Each arm
accepts the same values as a `from` slot and contributes `SELECT * FROM <arm>`:
a table name, a fragment, a tagged query, a relation part, or an `@expr/*`
expression. An expression can return table data, which Noemata binds as an
external table, or a relation. Identical expressions in `from` slots and union
arms share a binding. Each tagged query uses its own level context.

The union level accepts `with`, `order_by`, `limit`, and the level options.
`structuredQueryToNode` lowers the arms to a left-nested chain of
`set_operation` nodes. When the level has `with`, `order_by`, or `limit`, the
function wraps that chain in a `SELECT *` so ClickHouse applies those clauses
to the combined rows.

```json
{
  "@expr/query": {
    "union_all": [{ "query": { "from": "a" } }, { "query": { "from": "b" } }],
    "limit": 10
  }
}
```
