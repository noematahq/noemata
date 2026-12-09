# `@expr/state`

Creates a writable, in-memory reactive value backed by a `BehaviorSubject`.

The default value is provided in the expression input. Consumers can later
update the value via `context.setBindingValue(key, newValue)` once the state is
declared under a key in a `@block/context` `extend` map.

This is the in-memory member of the state-expression family. See
[`packages/dev-docs/content/frames/state-expressions.md`](../../../../../../../../packages/dev-docs/content/frames/state-expressions.md)
for the full family (`@expr/state`, `@expr/url_state`, `@expr/local_state`) and
the context-vs-medium model.

## Progressive Input

```jsonc
// Primitive shorthand — default value is the primitive itself
{ "@expr/state": "light" }
{ "@expr/state": 42 }
{ "@expr/state": true }

// Object form — `defaults` may itself be an expression, resolved once on init
{ "@expr/state": { "defaults": { "@expr/timerange": { "from": { "value": -15, "unit": "minutes" } } } } }
```

## Behavior

- Returns a `BehaviorSubject<T>` initialized with the default value.
- The context reducer stores it as-is (no `shareReplay` wrapping).
- `context.setBindingValue(key, value)` calls `.next()` on the subject.
- `context.update()` preserves existing `BehaviorSubject` instances for the same
  key across re-renders to maintain subscriber connections.
- Lifecycle is owned by the declaring `@block/context`: when it unmounts, the
  subject is completed and the value is forgotten. Inside `@block/foreach`, each
  iteration's child context yields an independent value.
