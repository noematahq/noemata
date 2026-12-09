# `@block/context`

Creates a child context for descendants, optionally extending it with compiled expression bindings.

## Progressive Input

`BlockContextProps = WithBlock<BlockContextOwnProps, Block>`

- **Own props**: `{ extend: Record<string, Expression | Primitive | Primitive[]> }` — expressions or primitive values whose compiled values become context bindings. Non-expression values are automatically treated as bindings with the primitive value as their default.
- **Children**: via `WithBlock` — inline `@block/...` key or explicit `block` property.

## Examples

### Scoping only (no extensions)

```json
{ "@block/context": { "@block/text": "hello" } }
```

### Extending context with expressions

```json
{
  "@block/context": {
    "extend": {
      "greeting": { "@expr/literal": "hello" }
    },
    "block": { "@block/text": { "text": { "@expr/state": "greeting" } } }
  }
}
```

### Extending context with primitive defaults

Non-expression values are automatically wrapped into a `@expr/state` with the value as its default.

```json
{
  "@block/context": {
    "extend": {
      "user_id": 123
    },
    "block": { "@block/text": { "text": { "@expr/state": "user_id" } } }
  }
}
```

### Extending context with primitive defaults

Non-expression values are automatically wrapped into a `@expr/binding` with the value as its default.

```json
{
  "@block/context": {
    "extend": {
      "user_id": 123
    },
    "block": { "@block/text": { "text": { "@expr/binding": "user_id" } } }
  }
}
```

### Querying the scope this block opens

An `extend` expression resolves context keys against **this** context, so the
`timerange`/`frame` and the query that uses them go on one block — no nested
pair. A query in `extend` runs over the window this block sets and against the
frame it resolves, exactly like the blocks below it.

```json
{
  "@block/context": {
    "timerange": { "from": { "value": -7, "unit": "days" } },
    "extend": { "rows": { "@expr/query": "SELECT count() FROM traces" } },
    "block": { "@block/text": { "text": { "@expr/handlebars": "{{rows}}" } } }
  }
}
```

## Reducer

- Goes through `usePublishContext()` — a child context, `useExtendedValues()`, and
  a closing `context.update`. `@expr/context` uses the same recipe, so an `extend`
  map means the same thing on either.
- Compiles each `extend` entry via `useCompiler()` with `shareReplay(1)` (except for BehaviorSubjects).
- Compiles and publishes entries in an explicit key order — the engine slots this
  block owns (`_frameRuntime`, `_filter`, `_colorScale`, `_timerange`,
  `_timerange_evaluation`) lead, so an entry that resolves one at compile time
  finds it filled. The order is passed rather than read off the merged map, which
  JS would reorder by hoisting any integer-like authored key ahead of those slots.
  Each entry is published as it compiles (`context.publish`); the closing
  `context.update(entries)` in a `useEffect` owns which keys survive the cycle.
- With `frame`, publishes `_templateRegistry` with the frame's template registry
  first and the surrounding registry as a fallback. Blocks below the context
  can reference templates loaded by either registry.
- Returns `{ element: null, children, context }`.

### Seeding filters

The `filters` option opens a filter scope and registers each entry in that scope. When `frame` is absent, the scope also uses filters from the surrounding scope.

```json
{
  "@block/context": {
    "filters": [
      "StatusCode = 'Error'",
      { "field": { "column": "ServiceName", "value": "checkout" } }
    ],
    "block": { "@block/text": "filtered" }
  }
}
```
