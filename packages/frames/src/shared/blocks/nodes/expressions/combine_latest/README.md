# `@expr/combine_latest`

Resolves an array of expressions in parallel and emits an array of
their latest values. Re-emits whenever any inner expression emits.

## Schema

```ts
type ExprCombineLatestInput = Expression[];
```

## Examples

```json
{
  "@expr/combine_latest": [{ "@expr/get_context": "userName" }, { "@expr/get_context": "userRole" }]
}
// → ["Alice", "admin"]
```

## Behavior

- Each input expression is compiled under a positional key
  (`"0"`, `"1"`, …), so the inner Observables retain stable identity
  across cycles.
- The outer `useMemo` keys on the spread of the input array, so
  reference-stable inputs produce a reference-stable output Observable.
- Empty inputs emit an empty array immediately.
- Backed by `combineLatest`, so the first emission waits for every
  inner Observable to emit at least once.
