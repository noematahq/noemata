---
title: 'State & context'
description: 'Expressions for values shared across the page that blocks read and write.'
---

State is a value shared across several blocks: a control can write it and a query can read it. The usual shape is to declare a piece of state once — in a [`@block/context`](../blocks/composition-and-reuse.md)'s `extend` — and then bind both a control and a query to the same key. Change the control, and everything bound to that key re-evaluates.

The choice between the state expressions is really a choice about **where the value lives**, which decides whether it survives a reload or a shared link. The full options are in the [expression reference](../../reference/expression-reference.md).

## Declaring state: `@expr/state`, `@expr/url_state`, `@expr/local_state`

These three create a writable value; pick by how long it should stick around:

- **`@expr/state`** — in memory. Resets on reload. The default for transient UI state (a selected tab, a hovered row).
- **`@expr/url_state`** — mirrored to the URL. Survives reloads and, crucially, makes the page **shareable** — a filtered, time-bounded view is just a link. Reach for it for anything a user would want to bookmark or send: the time range, active filters, the selected entity.
- **`@expr/local_state`** — persisted in the browser. Survives reloads but stays on that machine. Good for per-user preferences (a default page size, a collapsed sidebar, a table's `displayed_columns`) that shouldn't ride along in shared links.

```json
{ "@expr/state": "light" }
```

```json
{ "@expr/url_state": { "key": "theme", "schema": { "type": "string" }, "defaults": "light" } }
```

`@expr/local_state` takes exactly one of `key` and `id`. A `key` stores a
separate value for each frame. An `id` stores one value shared by every frame,
for preferences that should follow the user across pages:

```json
{
  "@expr/local_state": {
    "id": "manage_load_cpu",
    "schema": { "type": "boolean" },
    "defaults": true
  }
}
```

## Binding to state: `@expr/context_state` and `@expr/get_context`

The declarations above _create_ a slot; these _bind_ to one already in scope:

- **`@expr/context_state`** resolves a slot so a control can both read and write it — this is what you put on a `@block/checkbox`'s `checked` or in a query that should react to a selection.
- **`@expr/get_context`** reads a context value, read-only — use it when you only need the current value and have nothing to write back.

```json
{ "@expr/context_state": "selectedStatus" }
```

```json
{ "@expr/get_context": "timerange" }
```

## `@expr/context`

The expression-level way to provide context: evaluate an inner expression with extra bindings added to scope. Most of the time you'll shape context with the `@block/context` block instead, but reach for this when the value you're computing needs to inject a binding for a nested expression.

```json
{
  "@expr/context": {
    "extend": { "greeting": { "@expr/literal": "Hello!" } },
    "expression": { "@expr/get_context": "greeting" }
  }
}
```

`extend` behaves exactly as it does on `@block/context`: entries can reference each other, and an entry that reads its _own_ key gets the enclosing scope's value, so you can derive from what you're shadowing.

```json
{
  "@expr/context": {
    "extend": {
      "unit": { "@expr/literal": "ms" },
      "label": { "@expr/handlebars": "{{duration}} {{unit}}" }
    },
    "expression": { "@expr/get_context": "label" }
  }
}
```

In a pipeline, `@expr/context` can wrap an operator. The operator receives the
preceding value inside the extended context. Set `from` to select another source;
that source resolves in the caller's context before `extend` applies. A standalone
context wrapping a source-less operator requires `from`. A wrapped standalone
expression, such as `@expr/get_context`, still evaluates independently.

```json
{
  "@expr/pipeline": [
    {
      "@expr/from_rows": [
        { "name": "checkout", "duration_ms": 250 },
        { "name": "catalog", "duration_ms": 80 }
      ]
    },
    {
      "@expr/context": {
        "extend": { "slow_ms": { "@expr/literal": 200 } },
        "expression": {
          "@expr/query": { "where": "duration_ms > {slow_ms:UInt32}" }
        }
      }
    }
  ]
}
```

The query receives the preceding table and binds `{slow_ms:UInt32}` to the
context value `200`. The result contains only
`{ "name": "checkout", "duration_ms": 250 }`. The `slow_ms` binding applies only
inside this `@expr/context`; later pipeline steps use the enclosing context.

## `@expr/timerange`

Builds a time range relative to now — handy as a frame's `settings.default_timerange` or to seed a `@block/context`'s window. `from` is an offset (`{ value, unit }`) or a date-math string like `"now-15m"`; the optional `to` defaults to now, and `label` names the range in the picker. The optional `comparison` is the offset of the [comparison window](queries.md#comparison-windows) (`{ "value": -1, "unit": "days" }`); `{ "shift": "previous_period" }` moves a query's window by it.

```json
{ "@expr/timerange": { "from": { "value": -15, "unit": "minutes" } } }
```
