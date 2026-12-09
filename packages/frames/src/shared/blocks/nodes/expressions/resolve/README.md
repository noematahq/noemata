# `@expr/resolve`

Walks an arbitrary value and evaluates any `@expr/*` expressions found
inside, returning the same shape with expressions substituted by their
resolved values.

Where `@expr/object` is a structural builder (you supply key/value
slots), `@expr/resolve` is a deep substitution operator: it accepts
any JSON-like tree and resolves embedded expressions in place.

## Schema

```ts
type ExprResolve = {
  '@expr/resolve': unknown;
};
```

The input is any value: primitive, array, plain object, or expression.

## Examples

Mixed static and dynamic fields:

```json
{
  "@expr/resolve": {
    "title": "Dashboard",
    "user": { "@expr/get_context": "userName" },
    "tags": ["static", { "@expr/get_context": "currentTag" }]
  }
}
```

Top-level expression:

```json
{ "@expr/resolve": { "@expr/get_context": "value" } }
// → resolved value of `value`
```

Deeply nested:

```json
{
  "@expr/resolve": {
    "users": [{ "name": "Alice", "city": { "@expr/get_context": "city" } }]
  }
}
```

## Behavior

- Walks plain objects and arrays element-wise.
- At each position, if the value is an expression (object with a single
  `@expr/*` key), it is evaluated in its own positional slot and replaced by
  its resolved value. A changed expression replaces only its slot.
- Reactive: re-emits when any nested expression emits a new value.
  Internally uses `combineLatest` across all collected sub-observables.
- Subtrees with no expressions emit once and never change.

## Safety

- **Depth-capped** at 64. Throws `ResolveDepthExceededError` on
  excessive nesting — a guard against accidental cycles or runaway
  configs.
- **No escape hatch**: any plain object whose single key starts with
  `@expr/` is treated as an expression, even if it appears inside what
  the author thinks of as data. To embed literal `@expr/*` keys, wrap
  the surrounding value in `@expr/literal`.
- **Non-plain objects pass through**: class instances (`Date`,
  `RegExp`, etc.) and other non-plain objects are returned as-is and
  not descended into.
