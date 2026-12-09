# `@expr/object`

Constructs a single-entry object from an expressible key-value pair.

## Schema

```ts
type ExprObjectInput = {
  key: Expressible<string>;
  value: Expressible<unknown>;
};
```

Both `key` and `value` can be raw values or expressions.

## Examples

Static key and value:

```json
{ "@expr/object": { "key": "name", "value": "Alice" } }
// → { "name": "Alice" }
```

Dynamic value from context:

```json
{ "@expr/object": { "key": "greeting", "value": { "@expr/get_context": "message" } } }
// → { "greeting": <resolved message> }
```

Dynamic key from context:

```json
{ "@expr/object": { "key": { "@expr/get_context": "fieldName" }, "value": "red" } }
// → { <resolved fieldName>: "red" }
```

## Behavior

- Compiles both `key` and `value` as expressible sub-values.
- Combines with `combineLatest` — re-emits whenever either changes.
- Output is always a single-entry `Record<string, unknown>`.
