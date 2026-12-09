---
title: 'Views'
description: 'A view defines named tables, columns, and metrics that blocks can query.'
---

A view defines named tables, columns, and metrics for the blocks in a frame. Blocks query names such as `ErrorRate`, `DurationP95`, and `IsError` instead of repeating SQL. A view can also declare the time column and the values used to scope queries.

Name count scalars with a singular noun followed by `Count`, such as `RequestCount` or `FailedRunCount`. Reserve collection names for collections and use `Rate` or `Share` for rates and ratios. Queries should select these declared names directly; see [column naming and aliases](../pages/expressions/queries.md#column-naming-and-aliases).

Define `ErrorRate` once in the view. Blocks that select it use the same expression. Queries against a view inherit the current time range, active filters, and frame parameters.

Here is a whole small view, in `services/index.frame.json`:

```json
{
  "view": {
    "tables": {
      "traces": {
        "table": {
          "from": "otel_traces",
          "timestamp": "Timestamp",
          "with": {
            "IsError": "lower(StatusCode) = 'error'",
            "RequestCount": "count()",
            "ErrorRate": "countIf(IsError) / nullif(count(), 0)"
          }
        }
      }
    }
  }
}
```

The page beside it, in `services/index.page.json`, reads the `ErrorRate` metric:

```json
{
  "title": "Services",
  "page": {
    "@block/stat": {
      "title": "Error rate",
      "value": {
        "@expr/query": "SELECT ErrorRate FROM traces"
      },
      "format": "percent"
    }
  }
}
```

The `view` field schema is in the [frame schema reference](../reference/frame-schema.md).

## Tables and imports: build on what's already there

A view has two keyed records: `tables`, keyed by the CTE aliases blocks reference, and `imports`, keyed by frame name. Each table entry uses `table` for rows or `timeseries` for [samples of series](measures.md). Its `from` field names a database table or [another alias](#derived-tables-split-one-stream-into-sub-views):

```json
{
  "view": {
    "tables": { "traces": { "table": { "from": "otel_traces", "timestamp": "Timestamp" } } }
  }
}
```

`from` defaults to the alias key. For example, `{ "otel_traces": { "table": {} } }` reads the physical `otel_traces` table. Prefer a distinct semantic alias, such as `traces`. A physical table name then always refers to the raw table in both structured `from` fields and SQL.

`from` can call a table function as text or as a `table_function` object, as in a [query `from`](../pages/expressions/queries.md). The view table reads the rows returned by the call, and its column check runs over the call. This example reads the current and versioned `query_log` tables:

```json
{
  "view": {
    "tables": {
      "queries": {
        "table": { "from": "merge('system', '^query_log(_[0-9]+)?$')", "timestamp": "event_time" }
      }
    }
  }
}
```

View tables over table functions do not support [stored columns, projections, or rollups](../accelerators/database-resources.md). Root `from` text that is neither a table name nor a table function call, such as `system.parts AS p`, fails validation.

For a query over one source, Noemata preserves explicitly referenced columns through generated subqueries when every dependency and scope can be resolved. This includes ClickHouse `ALIAS` and `MATERIALIZED` columns. A source query that selects unchanged columns can also be narrowed when each required column has exactly one possible source item. A referenced `WITH` binding must be excluded by the authored source projection; a bare table does not establish this. ClickHouse `COLUMNS()` regexes are evaluated locally only for a supported syntax subset and column names with equivalent JavaScript matching. Narrowed selectors retain ClickHouse's column enumeration, including its treatment of subcolumns and virtual columns. Unsupported selectors, source clauses, or query scopes retain the authored source. Ambiguous binding names also retain their original scope through fusion. Compilation does not fetch table schemas.

An authored `SELECT *` keeps ClickHouse's wildcard behavior and excludes `ALIAS` and `MATERIALIZED` columns by default. Keep an explicit source query exposing the required aliases when queries use unsupported scopes, such as joins or references to renamed outputs in `ORDER BY`.

Integrations install **base views** that name and shape telemetry. Import the tables you need from a base view instead of starting from a raw table:

```json
{
  "view": {
    "imports": { "@opentelemetry/views/combined": { "tables": ["traces", "entry_requests"] } },
    "tables": {}
  }
}
```

`tables` is required. It lists the names the import takes, or maps a name of your view to a table of the imported view, as in `{ "tables": { "all_spans": { "from": "traces" } } }`. Each name in a view comes from one import or one table of your own: two imports that give the same name, or a table of your own named like an imported one, are an error.

An import key that starts with `./` or `../` names a frame [relative to the file](../reference/frame-schema.md#relative-frame-ids) where the import appears. For example, `{ "imports": { "./views/containers": { "tables": ["containers"] } } }` imports the `containers` table of a frame in a `views/containers` subdirectory.

An import provides the source view's scalars and scoping, including names such as `DurationP95` and `IsError`. A view can import several sources. A query that reads one table sees that table's scalars. If a query joins tables with the same scalar name, the definitions must match; otherwise, use distinct names.

`timestamp` names the column a [`@expr/timeseries_query`](../pages/expressions/queries.md) buckets on. You set it on base tables; frames built on `imports` inherit it.

## Derived tables: split one stream into sub-views

One physical table often carries several kinds of row that behave like separate datasets. `otel_logs` holds every Claude Code event — API requests, tool decisions, hook runs — each with its own fields. Repeating `WHERE EventName = 'api_request'` in every panel is noise, and the vocabulary blurs: `DurationMs` means something different for an API request than for a hook.

Point a table's `from` at **another alias** and it _derives_ from it — same rows, narrowed by one more predicate, plus its own scalars:

```json
{
  "view": {
    "imports": {
      "@opentelemetry/views/logs": {
        "tables": ["logs"],
        "where": "ServiceName = 'claude-code'"
      }
    },
    "tables": {
      "events": {
        "table": {
          "from": "logs",
          "where": "ScopeName = 'com.anthropic.claude_code.events'"
        }
      },
      "api_requests": {
        "table": {
          "from": "events",
          "where": "EventName = 'api_request'",
          "with": {
            "DurationMs": "toFloat64OrNull(LogAttributes['duration_ms'])",
            "RequestCount": "count()"
          }
        }
      }
    }
  }
}
```

Now a panel just says `"from": "api_requests"` and selects `RequestCount` — the scope is in the view where it belongs. `api_requests` inherits everything above it: the `logs` alias's `timestamp`, the service filter, and every scalar the base view defines, on top of which it adds its own. Chains go as deep as you like. A derived table adds scalars and never redefines one an ancestor defines; when `DurationMs` genuinely differs per event type, give the two tables different names for it, or declare the base as a [parameterized table](#parameterize-a-table).

`from` resolves **alias-first**: a name matching another alias in the same view is a derivation; any other name is a physical table. Use semantic names for aliases to distinguish them from physical tables. An enabled `table` entry in the frame's resources files declares a physical table's columns. View tables whose `from` names that table use the declared columns ([Reading a declared table](../accelerators/database-resources.md#reading-a-declared-table)).

Derivations resolve inside the frame that authors them, before anything imports it. A frame importing yours can therefore pick `tables: ["api_requests"]` and get a complete table — the service filter, the scope predicate, the inherited scalars, the timestamp — without `logs` or `events` being exposed at all. It can also define its own alias called `logs` for something unrelated without disturbing yours.

Two rules make derived tables pay off:

**Scope the outer levels on a plain column.** A derived table's `where` lets the database skip data, and every sub-view below it inherits that predicate — so the highest level of a chain is where a cheap filter pays off most. A predicate on a plain column (`ScopeName`) prunes; one on a scalar that wraps its source in `coalesce`/`nullif`/`if` cannot, and a map lookup (`LogAttributes['event.name']`) is usually worse still, because telemetry tables carry projections that column predicates hit and map predicates miss. Split on the cheap column first, then refine with whatever the leaf needs.

**Do not name an alias after a physical table that another alias reads.** If an `otel_logs` alias has its own `where` or scalars, a sibling that reads `otel_logs` applies that alias definition again, in addition to the inherited definition. The compiler rejects the query, and `noemata validate` warns about the pair. When a `table` entry declares `otel_logs`, an alias named `otel_logs` selects the declared columns in a `WITH` entry, even without a `where` or scalars. Use a semantic name for the alias.

Filter suggestions, search, and the command palette query the shallowest table of a derivation chain instead of every branch. A derived table belongs to its parent's chain when it reads the parent alias and adds only `where` predicates and new scalars. A table that has a query level in `from` starts a new chain, and those lookups query it separately.

### Parameterize a table

A table's `where` can read a name the table does not define when the table declares it as a parameter. The entry is a `parameterized_table`, which is abstract: no block reads it. A derived table binds every parameter in `params` and is a concrete table:

```json
{
  "view": {
    "tables": {
      "all_service_logs": {
        "parameterized_table": {
          "parameters": ["service"],
          "table": { "from": "logs", "where": "service = '' OR ServiceName = service" }
        }
      },
      "service_logs": {
        "table": { "from": "all_service_logs", "params": { "service": { "literal": "" } } }
      },
      "checkout_logs": {
        "table": { "from": "all_service_logs", "params": { "service": { "literal": "checkout" } } }
      }
    }
  }
}
```

`service_logs` reads every service, and `checkout_logs` reads only `checkout`. A bound value is a scalar of the table, so a block can select `service`, and a table derived from `checkout_logs` inherits it. A parameter has no default: each concrete table is a binding with a name. An importing frame takes a concrete table by name, or binds the abstract table itself in the import's `tables` map (see [Import](../reference/frame-schema.md#import)). The core detection view declares `all_frame_detections` this way, with `frame_detections` bound to every frame and `detections` bound to the page's frame.

## Combine tables: a query level in `from`

A table's `from` can be a query level instead of a name, written the way a nested `from` of [`@expr/query`](../pages/expressions/queries.md) is: `{ "query": … }` or `{ "unbound_query": … }` around a structured query or SQL text. The level joins or nests physical tables around a root table, and the view reads the result as one table. For example, this view joins each part event to the active-part count for its partition:

```json
{
  "view": {
    "tables": {
      "part_events": {
        "table": {
          "from": {
            "query": {
              "from": "system.part_log",
              "left_join": {
                "from": {
                  "unbound_query": {
                    "select": ["database", "table", "partition_id", "count() AS active_parts"],
                    "from": "system.parts",
                    "where": "active",
                    "group_by": ["database", "table", "partition_id"]
                  }
                },
                "as": "active_partitions",
                "using": ["database", "table", "partition_id"]
              }
            }
          },
          "timestamp": "event_time",
          "with": { "PartitionActivePartCount": "active_parts" }
        }
      }
    }
  }
}
```

The table's CTE selects `*` from the joined relation. The view's `where`, `timestamp`, and scalars can read columns from the root and joined tables. Unqualified names shared by both sides resolve to the root. With `on` instead of `using`, a same-named right-side column is exposed as `<alias>.<column>`.

Every level is tagged, and the tag says which window the level resolves against:

- `query` resolves against the window of the query reading the view, including that query's `timerange.transform`. `_time_start` and `_time_end` inside it carry that window. A `timerange.transform` on the level replaces the inherited one (`{ "query": { …, "timerange": { "transform": { "shift": "previous_period" } } } }`).
- `unbound_query` resolves against no window. `_time_start` and `_time_end` inside it are far-future instants, so the level reads current state, such as the active parts above.
- `range_query` and `timeseries_query` choose a bucket width per level, which the query reading the view decides, so a view `from` rejects them.

The outer level holds the table's rows, and the view's time predicate applies to those rows in the CTE `WHERE` whatever its tag, so the outer level is written as `query`. The tag matters on the levels nested in join targets.

A level written as SQL text must parse as a statement; text the parser rejects is a validation error, since the tag could not scope it.

These rules apply to a query level in `from`:

- The level's own `from` is the root and resolves alias-first, like a plain `from`. If the root names a sibling alias, the table inherits that alias's `where`, `timestamp`, and scalars only when no level down to the root has a `select` or `group_by` or is SQL text. A projection would remove columns required by inherited scalars.
- A join target, a nested level, and a `with` CTE name physical tables only. A name there that matches a view alias is a resolution error.
- A name that matches a `with` CTE of the level or of an enclosing level reads that CTE, wherever the `with` lists the CTE. A root that names a CTE names no table or alias, so the table inherits nothing through the root. In the definition of the CTE itself, the CTE's name reads what the name reads outside the `with`: a CTE of an enclosing level, or else the physical table. A `with` scalar binds no table name.
- A plain alias can derive from a table with a query level, inheriting the level and adding its own `where` and scalars. A query level whose root is such a table nests the parent's level at its root.
- The time range is added to the table's `WHERE` after the join. For a large join target under `query`, use `_time_start` and `_time_end` to bound its rows; see [Parameters](#parameters-scope-a-view-to-one-entity) for their behavior.
- A level can combine rows with `union_all`: `{ "query": { "union_all": [ { "query": … }, { "unbound_query": … } ] } }`. Each arm is a tagged level or a physical table name. The level's `order_by` and `limit` apply to the combined rows, and columns match by position. A union level has no root to inherit from a sibling alias. Every table read by its arms counts as a joined table.
- `{name:Type}` placeholders in a level's `where` and `on` bind from the view's parameters, as in a table `where`.
- A table with a query level in `from` hosts no [stored columns, projections, or rollups](../accelerators/database-resources.md). Declare those on an alias that reads one physical table.

## Scalars: name your data once

The `with` map is where a view names its data — a set of named expressions every query can use. There are two kinds, depending on whether they aggregate:

- a **derived column** transforms a row — `"DurationMs": "Duration / 1e6"`, `"IsError": "lower(StatusCode) = 'error'"`
- a **metric** aggregates — `"RequestCount": "count()"`, `"ErrorCount": "countIf(IsError)"`

Scalars can build on earlier scalars, so a view reads like a small vocabulary rather than a wall of SQL:

```json
{
  "view": {
    "tables": {
      "traces": {
        "table": {
          "from": "otel_traces",
          "timestamp": "Timestamp",
          "with": {
            "DurationMs": "Duration / 1e6",
            "IsError": "lower(StatusCode) = 'error' OR HttpStatusCode >= 500",
            "RequestCount": "count()",
            "ErrorCount": "countIf(IsError)",
            "ErrorRate": "ErrorCount / nullif(RequestCount, 0)",
            "DurationP95": "quantileOrNull(0.95)(DurationMs)"
          }
        }
      }
    }
  }
}
```

Expression scalars and measure SQL fields cannot read `{name:Type}` placeholders. Only queries that supply a placeholder value can read SQL that uses it. Validation reports these cases as `view_scalar_placeholder`. Write a threshold as a literal, or redeclare the scalar in a `.overrides.json` overlay to set a deployment-specific value. Table `where` filters can read placeholders; see [Parameters](#parameters-scope-a-view-to-one-entity).

When a value needs presentation metadata — a display title, or a format so every block renders it consistently — wrap it in `value` instead of writing a bare string:

```json
{
  "with": {
    "DurationP95": {
      "value": {
        "expression": "quantileOrNull(0.95)(DurationMs)",
        "title": "p95 latency",
        "format": "duration"
      }
    }
  }
}
```

`value` is one kind of `with` entry. The others — `counter`, `level`, `rate` — declare a
[metric reading](measures.md) rather than SQL.

Most formats have a bare shorthand — `"percent"`, `"bytes"`, `"duration"`, `"rate"`, `"number"`, `"date"`, `"relative"`, `"day"` (an ISO day-of-week number as a localized weekday name) — and an object form for tuning. Currency is object-only: `{ "currency": "USD" }`. A duration reads milliseconds and a rate reads per-second by default, so name a unit only when the value differs, and name it **by direction**: `input` is what the value is in, `output` what to render it as. A percent rounds to a whole number; `{ "percent": { "decimals": 2 } }` keeps up to two fraction digits, so `0.0012` renders as `0.12%`.

```json
{ "format": { "duration": { "input": "seconds" } } }
```

```json
{ "format": { "rate": { "output": "minutes" } } }
```

A date renders absolutely by default, in UTC — the timezone queries align their buckets to, so a formatted value reads the same as the chart axis beside it. Its object form takes a **mode** — `"absolute"` or `"relative"` — or tunes one: `absolute` names a [`date-fns`](https://date-fns.org/docs/format) pattern, `relative` reads small deltas as human text ("a minute ago") and falls back to absolute past a threshold.

```json
{ "format": { "date": "relative" } }
```

```json
{ "format": { "date": { "absolute": "yyyy-MM-dd" } } }
```

```json
{ "format": { "date": { "relative": { "threshold": "hours" } } } }
```

On a block, `format` also takes an expression — on `@block/text` and `@block/stat`, on any of a plot's scales (axis, colour, facet) and a chart's `value` / `color`, and per column on `@block/table` and `@block/kv` — so how a value reads can follow the page's state rather than being fixed when the frame is written:

```json
{
  "@block/stat": {
    "title": "Spend",
    "value": "Cost",
    "format": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "currency" },
          "cases": { "usd": { "currency": "USD" }, "eur": { "currency": "EUR" } }
        }
      }
    }
  }
}
```

A plot axis's **`label`** takes an expression for the same reason, so a chart whose measure is chosen at runtime names it — `"scales": { "x": { "label": { "@expr/context_state": "measure" } } }`. The label is also what a bar's hover readout falls back to when the bar is coloured by its own band, so pairing it with an expressible `format` makes the whole readout follow the chosen measure.

A scale's **`domain`** is expressible too, which matters because the domain is what _orders_ a categorical scale — band order, stack layering, and legend order all follow it. A chart whose breakdown is chosen at runtime has a different vocabulary per choice, so the domain has to follow the choice:

```json no-validate
{
  "scales": {
    "color": {
      "domain": {
        "@expr/case": {
          "lookup": {
            "from": { "@expr/get": "breakdown" },
            "cases": { "By effort": ["low", "medium", "high", "xhigh", "max"] }
          }
        }
      }
    }
  }
}
```

A branch that names no domain is simply omitted — the scale falls back to the natural order Plot derives from the data. Note that an explicit domain **reserves a slot for every value it lists**, so a level with no rows in the window renders as an empty band rather than closing up; for an ordinal ladder that is usually what you want, since the chart then reads the same across windows.

A block that displays a column with a declared `title` or `format` uses them without being told: `@block/table` heads the column and formats its cells, `@block/kv` labels and formats the row, a plot formats the axis ticks, the hover readout, and the colour legend of the channel bound to it, and `@block/waffle`, `@block/treemap`, `@block/arc` and `@block/waterfall` format the measure they encode as colour or size. Anything the block authors wins — a column's own `title` and `format`, a scale's `label` and `format`. On a chart the default reaches the scales that carry magnitudes: a category axis keeps its labels, a categorical colour encoding keeps its series names, and a time axis keeps the ticks Plot picks per granularity. Where several marks share one scale, a mark that declares nothing abstains and the marks that do declare must agree, since one axis cannot read as both a duration and a count.

The match uses the returned column name or the bare column name selected under an alias. Both `"select": ["DurationP95"]` and `"select": [{ "as": { "Latency": "DurationP95" } }]` use the `DurationP95` declaration. A computed column, such as `{ "as": { "Seconds": "DurationP95 / 1000" } }`, has no matching scalar declaration, so the block sets its presentation. An outer alias also has no matching declaration when its `from` subquery computes the selected column, even if the subquery gives that column a scalar name.

A view scalar's `format` stays a literal. It is the declaration that makes a value read the same in every block that asks for it by name, so it shouldn't depend on what any one page is doing; a block that needs something else overrides it on its own column.

## Scope: carve out what the frame is about

A view usually represents a _subset_ of a table — database calls, server spans, one service's traffic. `where` is how you carve that out, and it applies to every query in the frame so individual blocks don't each repeat it:

```json
{
  "view": {
    "imports": {
      "@opentelemetry/views/traces": { "tables": ["traces", "db_calls"], "where": "IsDbCall" }
    },
    "tables": {}
  }
}
```

An import's `where` applies to every table the import takes. A table's own `where` scopes that table alone, which — together with distinct aliases over one physical table — is how a multi-table view filters each source differently.

## Parameters: scope a view to one entity

One frame can serve many entities. For example, `services/{ServiceName}` can
render the `checkout` or `cart` service. List each route param in
`scope.params` by its `{Name}` path segment. Noemata adds a comparison to every
view table: `ServiceName = value`. To compare the param to a differently named
column, map the segment name to the column, as in `{ "Database": "database" }`.

```json
{
  "scope": { "params": ["ServiceName"] },
  "view": {
    "imports": { "@opentelemetry/views/combined": { "tables": ["traces", "entry_requests"] } },
    "tables": {}
  }
}
```

Ancestor route params also scope the view. A frame at
`services/{ServiceName}/operations/{Operation}` is filtered by both
`ServiceName` and `Operation`.

Use `scope.where` to filter a route and its descendants. For example, a
`services/` frame can limit its service pages to one namespace:

```json
{
  "scope": { "where": "ServiceNamespace = 'shop'" },
  "view": {
    "imports": { "@opentelemetry/views/combined": { "tables": ["traces", "entry_requests"] } },
    "tables": {}
  }
}
```

`scope.where` applies to this route and its descendants, including child frames
with their own views. A `{Name:String}` placeholder binds the route param
`Name`. When `scope.where` restates a param comparison to improve pruning, make
the filter true for every row that comparison selects. Otherwise the filter
removes valid rows. See [Scope](../reference/frame-schema.md#scope).

The URL supplies each route param value. A parent that embeds the frame can
also provide the value.

For a table that reads a physical table, Noemata checks the database catalog
for each route param column. If the catalog lists no matching column and the
table declares no scalar with that name, the table returns no rows on the
route. Subcolumns of listed columns, such as `details.region` of a tuple, and
ClickHouse virtual columns, such as `_partition_id`, count as columns. Tables
that read a `from` query, inline view, or table function keep the comparison;
the query can fail if that source lacks the column.

Set `disable_auto_scope: true` when a table should keep its rows on the route
or lacks a column used by a `scope.where` filter. This removes the table's
route param comparisons and all `scope.where` filters. Add any needed filter
to the table's own `where`.

A table can have a param column that is always blank. The generated comparison
then matches no rows, and the panel appears empty. Set `disable_auto_scope` for
that table when its param column is always blank.

Scoping it yourself often means a subquery — the rows you want don't carry the column, so you reach them through rows that do. The time range folds into the table you're filtering but can't reach inside that subquery, so left unbounded it scans your whole retention window on every query of the view. `_time_start` and `_time_end` carry the queried window's bounds as epoch milliseconds so you can bound it yourself. In the app, `noemata run` and `noemata test`, the queried window is the selected range expanded to the bucket grid (start rounded down, end rounded up; the step is 10 seconds for a 15-minute range and 15 minutes for a 24-hour range). The app queries the exact range after the user runs the **Disable time range rounding** command, and the CLI does so with `--no-round-timerange`. `_time_end` and `_time_range` end at the selected end, so a rounded window adds no future time to them. Workflow runs query their occurrence window unrounded:

```json
{
  "where": "SessionId IN (SELECT DISTINCT SessionId FROM otel_logs WHERE UserEmail = {UserEmail:String} AND Timestamp >= fromUnixTimestamp64Milli(_time_start) - INTERVAL 12 HOUR AND Timestamp < fromUnixTimestamp64Milli(_time_end))"
}
```

Widen that bound rather than matching the window exactly: a row inside the window can belong to something defined before it — a session resumed from yesterday — and an exact bound won't find that definition, so the row silently loses its scope.

## How a block uses the view

Blocks don't see raw tables; they see the view. A query selects the scalars by name, and the view's scope, parameters, and the page's time range fold in automatically:

```json
{
  "@expr/query": {
    "from": "traces",
    "select": ["RequestCount", "ErrorRate", "DurationP95"],
    "where": "IsServerSpan"
  }
}
```

That query never mentions a time range, the service it's scoped to, or how `ErrorRate` is computed — the view supplied all three. The view names each value and says how it reads; the blocks arrange it, overriding the presentation only where a page needs something else.

## Next

- [Measures](measures.md) — declaring `counter`, `level`, `rate`, `sli`, and `distribution` readings.
- [Blocks](../pages/blocks/index.md) and [Expressions](../pages/expressions/index.md) — what queries the view, and how.
- [Templates & context](../pages/templates.md) — composing pages and reusable components over a view.
- [Frame schema reference](../reference/frame-schema.md) — every view, table, and parameter field.
