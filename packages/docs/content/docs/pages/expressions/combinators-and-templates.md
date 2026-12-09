---
title: 'Combinators & templates'
description: 'Expressions that assemble values from other values.'
---

Combinators combine values from other values: chain a transform pipeline, pick a value by case, merge several reactive inputs, or build up an object. Reach for one when a single query or state key isn't quite the shape a block wants. See the [expression reference](../../reference/expression-reference.md) for the exact inputs.

## `@expr/pipeline`

Runs a source expression through a sequence of [transform](transforms.md) operators, each receiving the previous result. Reach for it whenever you'd otherwise nest transforms inside transforms — it reads top-to-bottom instead of inside-out.

```json
{
  "@expr/pipeline": [
    { "@expr/query": "SELECT StatusCode, Duration FROM spans" },
    { "@expr/filter": { "where": "StatusCode > 0" } },
    { "@expr/derive": { "as": { "duration_ms": "Duration / 1000000" } } }
  ]
}
```

An operator may supply `from` to override the preceding value. Earlier steps still
execute in order. Standalone source forms are also accepted in operator positions;
expression-only nodes such as `@expr/get` belong inside `from`.

Nested operator pipelines use `{ "steps": [...] }`, with an optional `from`.
Standalone pipelines accept `[SOURCE, ...OPERATORS]`, `{ "from": SOURCE, "steps": [...] }`,
or `[SOURCE, { "steps": [...] }]`. An empty `steps` list returns the source.

### `@expr/set_context` in a pipeline

Publishes named values for the rest of the pipeline. Every entry is an operator:
without `from` it receives the incoming value; with `from` it selects its own
source. Downstream steps read the bindings with `@expr/get_context`. Entry names
may not start with `_`.

```json schema=operator
{
  "@expr/set_context": {
    "entries": {
      "failures": { "@expr/filter": { "where": "status == 'failed'" } },
      "channel": {
        "@expr/pipeline": {
          "from": { "@expr/get": "settings.channel" },
          "steps": []
        }
      }
    }
  }
}
```

An empty operator pipeline `{ "steps": [] }` captures its selected source without
transforming it. Use an explicit `from` to bind an expression-only value, including
a literal, context read, or expression template. A direct `@expr/use` entry resolves
an operator template.

`set_context` passes its selected source onward unchanged. Its own optional `from`
selects the default source for the entries and the rest of the pipeline. The source
evaluates once per input emission in the surrounding scope; entries share its value. Context
bindings are not persisted. Durable state writes belong in top-level workflow
steps; read state inside an entry's explicit source when needed.

### `@expr/query` as a pipeline step

A from-less structured query in step position runs SQL over the incoming value: the flow binds as the driving relation, so `select`/`where`/`group_by` read its columns, and a join key (`full_join`, `left_join`, …) joins another table against it — a view alias or an inline expression, with `as` aliasing the flow for the `on` predicate. SQL text and `{ "sql": … }` bodies stay complete queries with their own `FROM` and never consume the flow.

```json no-validate
{
  "@expr/pipeline": [
    {
      "@expr/query": {
        "from": "services",
        "select": { "as": { "ServiceName": "ServiceName", "value": "ErrorRate" } }
      }
    },
    {
      "@expr/query": {
        "as": "c",
        "full_join": { "from": "baselines", "as": "p", "on": "c.ServiceName = p.ServiceName" },
        "select": {
          "as": {
            "ServiceName": "coalesce(c.ServiceName, p.ServiceName)",
            "delta": "c.value - p.value"
          }
        }
      }
    }
  ]
}
```

## `@expr/case`

Picks a result by testing an expression. Use it to map a status to a colour, a mode to a label, or a setting to a table function. `@expr/case` takes one of two forms.

`lookup` matches the value of `from` against the keys of `cases`. `null` applies when the value is `null` or missing. `default` applies when no key matches, including a null or missing value when `null` is absent. Without a matching result, the case resolves to nothing.

```json
{
  "@expr/case": {
    "lookup": {
      "from": { "@expr/get": "status" },
      "cases": { "ok": "green", "error": "red" },
      "default": "gray"
    }
  }
}
```

`when` tests `branches` in order and resolves to the `then` of the first branch whose `is` condition holds. A branch uses its own `from` when present; otherwise it uses the `when` case's `from`. If no condition holds, `when` resolves to `else` or nothing.

```json
{
  "@expr/case": {
    "when": {
      "from": { "@expr/get": "cluster" },
      "branches": [
        { "is": { "null": {} }, "then": "merge('system', '^part_log')" },
        { "is": { "in": ["staging", "dev"] }, "then": "system.part_log" }
      ],
      "else": "clusterAllReplicas(_cluster_name, merge('system', '^part_log'))"
    }
  }
}
```

Conditions are `equals` (a string, number, or boolean), `in` (a non-empty list of those values), `null` (`{}`, which holds for a `null` or missing value), `empty` (`{}`, see below), `not`, `all`, and `any`. `when` requires at least one branch.

`empty` holds for a `null` or missing value, an empty string, a table without rows, an array or typed array without items, and a row without cells. A one-cell row or a one-column, one-row table is empty when its cell is `null` or an empty string. `empty` accepts any table or array, including numeric columns read with `@expr/get`, so it can test a query result or a list in state:

```json
{
  "@block/case": {
    "when": {
      "from": { "@expr/get": "visible" },
      "branches": [{ "is": { "empty": {} }, "then": { "@block/text": "No measures match." } }],
      "else": { "@block/table": { "from": { "@expr/get": "visible" } } }
    }
  }
}
```

- **Values.** `from` is any expression. A lookup, `equals`, `in`, and `null` accept a scalar, a one-cell row, an array or typed array with at most one item, or a one-column table with at most one row. An empty table, array, or typed array has no value. For example, `{ "@expr/get": "run.Outcome" }` returns an empty array when its query returns no rows, so the case selects the fallback. `empty` also accepts any table, row, array, or scalar. Other objects fail the case with an error. Select a column of a wider row or table with `@expr/get` and its `from` and `path`.
- **Keys.** A value matches a key or an `equals`/`in` option with the same text. A number `0`/`1` also matches `false`/`true`, and a boolean also matches `0`/`1`, because ClickHouse returns booleans as `UInt8`. A string matches only its own text.
- **Evaluation.** Every `from` expression is evaluated. Only the selected result is subscribed.

## `@expr/color`

Reads a source table, maps one of its values to a semantic colour tone, and appends the tone as a new column. Use it to colour a cell by its outcome, severity or status class (a named `palette`), or by where a number falls on a `scale`. Every source column passes through unchanged.

`from` is a table source (a sibling `@block/context` binding, an `@expr/query`, or any other table-producing expression). `value` is the SQL value to map: a bare column name (`"Outcome"`) or any SQL fragment (`"lower(SeverityText)"`, so a value that arrives mixed-case can be normalised before the lookup runs). `color` is the mapping, either `{ "palette": … }` or `{ "scale": … }`. `as` names the appended column (default `color`).

Chain it in a pipeline, once per column, then bind each appended column on its cell:

```json
{
  "@block/table": {
    "from": {
      "@expr/pipeline": [
        { "@expr/query": { "from": "spans", "select": ["Outcome", "Status"] } },
        {
          "@expr/color": {
            "value": "Outcome",
            "color": { "palette": "outcome" },
            "as": "outcome_bg"
          }
        },
        {
          "@expr/color": {
            "value": "Status",
            "color": { "palette": "http_status" },
            "as": "status_bg"
          }
        }
      ]
    },
    "columns": [
      { "title": "Outcome", "value": "Outcome", "background_color": { "@expr/get": "outcome_bg" } },
      { "title": "Status", "value": "Status", "background_color": { "@expr/get": "status_bg" } }
    ]
  }
}
```

Supported palettes: `outcome` (OTel `StatusCode` — `Unset`, `Ok`, `Error`), `severity` (OTel log severities), `http_status` (`1xx`–`5xx`), `annotation_severity` (`critical`, `warning`, `ok`, `info`, `neutral`). The `signal` and `cache` chart palettes have no tone equivalent and are not supported.

A value the palette does not define falls back to `unknown` — a `BackgroundColor` tone (default `'default'`, i.e. no tint). The long palette form names the palette and can set `unknown` and `aliases`. Each alias is a data value that takes the tone of the palette entry it targets, as in [chart palettes](../blocks/visualization.md#semantic-palettes):

```json
{
  "@expr/color": {
    "from": "spans",
    "value": "lower(SeverityText)",
    "color": {
      "palette": { "name": "severity", "unknown": "muted", "aliases": { "warning": "warn" } }
    },
    "as": "severity_bg"
  }
}
```

### Numeric scales

A `scale` buckets a numeric `value` into tones. It takes the same `type`, `domain`, `scheme`, `range`, `reverse` and `unknown` fields as a [`@block/plot` colour scale](../blocks/visualization.md), but `scheme`, `range` and `unknown` hold tones instead of CSS colours. The output is still a `BackgroundColor` tone, so a scale steps across tones rather than shades of one hue.

```json
{
  "@expr/color": {
    "from": "instances",
    "value": "HeapShare",
    "color": { "scale": { "type": "threshold", "domain": [0.75, 0.9] } },
    "as": "heap_bg"
  }
}
```

- `type: "threshold"` reads `domain` as ascending boundaries. _n_ boundaries give _n + 1_ steps, and a value equal to a boundary lands in the step above it, so the example tints `HeapShare` below 0.75 `default`, 0.75 up to 0.9 `warning`, and 0.9 or above `error`.
- `type: "quantize"` splits `[min, max]` into equal-width steps. Without a `domain` it reads the extent from the rows, and a column whose values are all equal takes the first tone. Values outside the domain take the first or last tone. A quantize scale without a `domain` always runs on the database.
- `type: "quantile"` takes no `domain`. It splits the rows into equal-count steps by rank, and rows with equal values share a step.
- `quantize` and `quantile` take one step per tone, or a bucket count through `{ "quantize": { "n": 4 } }` / `{ "quantile": { "n": 4 } }`.

The tones come from `scheme` or `range`, from the low end of the scale to the high end:

- `scheme` names a tone ramp: `alert` (`default`, `warning`, `error`; the default) or `health` (`success`, `warning`, `error`). The ramp is sampled evenly when the step count differs from its length.
- `range` lists one tone per step instead, e.g. `["default", "info"]`.
- `reverse: true` flips the order, for measures where low values are bad.
- `unknown` is the tone for a null value (default `default`).
- `domain` accepts an expression, e.g. `{ "@expr/get": "heap_limits" }`, so the boundaries can follow a setting or page state.

## `@expr/combine_latest` and `@expr/concat`

Merge several reactive inputs. **`@expr/combine_latest`** emits an array of the latest values of its inputs, re-emitting whenever any one changes — use it to feed a block something that depends on several state keys or queries at once. **`@expr/concat`** flattens several array-valued expressions into one list — handy for stitching together option lists or rows from more than one source.

```json
{
  "@expr/combine_latest": [{ "@expr/get_context": "userName" }, { "@expr/get_context": "userRole" }]
}
```

## `@expr/scalar`

Coerces a table down to a single value. Most scalar-typed props reject a query outright — a query yields a table, and a `title` is text — so when you genuinely want a query result in one, wrap it: `@expr/scalar` takes the sole cell of a one-row result (and errors on more rows than one). A few blocks do this for you where it's the obvious intent, like `@block/stat`'s `value`.

```json
{
  "@expr/scalar": {
    "@expr/query": {
      "from": "traces",
      "select": { "as": { "ServiceCount": "uniqExact(ServiceName)" } }
    }
  }
}
```

## `@expr/object`, `@expr/spread`, `@expr/pick`, `@expr/omit`, and `@expr/get`

Small value helpers. **`@expr/get`** reads a value out of context and walks a dot path into it (`"totals.TotalCost"`) — pull a single field out of a one-row query, or a nested property out of a state object.

```json
{ "@expr/get": "totals.TotalCost" }
```

With `{ "from", "path" }`, `@expr/get` walks a non-empty `path` from the value of `from` instead of a context value. Without `path`, it resolves to the value of `from`. On a table, a path segment reads a column: the cell of a one-row table, or the column's values otherwise.

```json
{ "@expr/get": { "from": { "@expr/get_context": "totals" }, "path": "TotalCost" } }
```

**`@expr/object`** builds a one-property object from a `{ key, value }` pair. Both positions take an expression, so the key can be computed too.

```json
{ "@expr/object": { "key": "env", "value": { "@expr/get_context": "env" } } }
```

```json
{ "@expr/object": { "key": { "@expr/get_context": "field" }, "value": 1 } }
```

A many-property object is a merge of pairs, which is what `@expr/spread` is for.

**`@expr/spread`** merges objects left to right — literal ones, expressions resolving to one, or `@expr/object` pairs — so a later part's keys win. Reach for it to assemble a map from pieces computed separately: a base set of values plus a conditional override.

```json
{
  "@expr/spread": [
    { "service": "checkout" },
    { "@expr/object": { "key": "env", "value": { "@expr/get_context": "env" } } }
  ]
}
```

Both are checked against the position they sit in: where a slot's type says what its values are, each `value` is validated against it rather than accepted as anything.

**`@expr/pick`** returns only the listed keys from an object. **`@expr/omit`** returns all keys except those listed. Both accept an object or an expression that resolves to one; a non-object source produces an empty object. Use them to separate a form's entry fields from its template parameters.

```json
{ "@expr/omit": { "from": { "@expr/get_context": "values" }, "keys": ["path", "name"] } }
```

```json
{ "@expr/pick": { "from": { "@expr/get_context": "values" }, "keys": ["service", "threshold"] } }
```

## `@expr/resolve`

Deep-substitutes any embedded `@expr/*` expressions inside a JSON-like value, leaving the surrounding shape intact. Reach for it to template a structured object — say, a block's config — where only some fields are dynamic.

```json
{
  "@expr/resolve": {
    "title": "Dashboard",
    "user": { "@expr/get_context": "userName" },
    "tags": ["static", { "@expr/get_context": "currentTag" }]
  }
}
```

## `@expr/from_expression_json`

Runs the expression returned by another expression, either as an object or as JSON text, and emits its values. When the source value changes, the new expression replaces the running expression. `null` emits `null`; any other value fails with `InvalidExpressionJSONError`.

```json
{ "@expr/from_expression_json": { "@expr/get": "row.Definition" } }
```

**`@expr/from_expression_json` runs untrusted content.** The resolved expression runs with the viewer's database access and can read context values, write state, and send its SQL text to the database as written. Use values from workspace files. Do not pass URL state, control values, telemetry, or query results that can contain data written outside the workspace. Relative refs are not resolved against a file.

## Operator templates

Declare expressions and operators together in `templates.expressions`, using
`reference` or `partial`. A partial declares a parameter schema;
parameter expressions evaluate in the caller's scope, defaults fill omitted properties,
and validation checks the resulting values. Updates remain reactive. A template returning
a writable state binding preserves that binding for controls.

```json
{
  "templates": {
    "expressions": {
      "parse_payload": { "reference": { "@expr/json_parse": {} } }
    }
  }
}
```

A pipeline `@expr/use` supplies its preceding value through the operator's `from`
slot. No implicit `input` context variable is created.

```json
{
  "@expr/pipeline": [
    { "@expr/literal": "{\"ok\":true}" },
    { "@expr/use": "./shared.templates.json#/expr/parse_payload" }
  ]
}
```

Outside a pipeline, use `{ "@expr/use": [SOURCE, { "ref": "REF", "params": {} }] }`
or `{ "@expr/use": { "from": SOURCE, "ref": "REF", "params": {} } }`.
The source evaluates in the caller's scope. An operator template may contain an
operator pipeline or call another operator template. Both forms resolve the same definition: `#name` abbreviates `#/expr/name`.
Without a source, the body must be a complete expression. With a source, the body
must accept operator invocation; an explicit `from` in the body overrides the
incoming source. Wrap expression-only bodies such as `@expr/get` in an identity
pipeline with an explicit `from` to use them as operators.

Effect operators in templates still require an invocation host; templates grant
no additional execution capabilities.
