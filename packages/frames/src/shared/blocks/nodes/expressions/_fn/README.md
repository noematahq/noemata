# `@expr/_fn`

Applies a JavaScript callback to the resolved value of an inner
expression. The callback is invoked once per distinct value
(reference equality); its return value becomes the emitted value
of the `@expr/_fn` expression.

The leading underscore in the id signals that this is a private,
**programmatic-only** expression — the callback cannot be serialized
as JSON. Use it from block-to-block reducers or other compilers that
need to apply a JS transform without leaving the expression graph.

## Schema

`@expr/_fn` uses the shared `OperableExpressionInput<P>` shape, with
`P = { callback: ExprFnCallback }`. Three surface forms are accepted:

```ts
type ExprFnCallback = (value: unknown) => unknown;
type ExprFnInputProps = { callback: ExprFnCallback };
type ExprFnInput = OperableExpressionInput<ExprFnInputProps>;
//   = [Expression, { callback }] | { from: Expression; callback: ExprFnCallback }
```

## Examples

Object form:

```ts
const doubled: ExprFn = {
  '@expr/_fn': {
    from: { '@expr/get_context': 'count' },
    callback: (value) => (value as number) * 2,
  },
};
```

Tuple form:

```ts
const doubled: ExprFn = {
  '@expr/_fn': [{ '@expr/get_context': 'count' }, { callback: (value) => (value as number) * 2 }],
};
```

Operator form (inside `@expr/pipeline`):

```ts
const pipeline = {
  '@expr/pipeline': [
    { '@expr/get_context': 'count' },
    { '@expr/_fn': { callback: (value: unknown) => (value as number) * 2 } },
  ],
};
```

The pipeline rewrites each operator step to `[from, props]`, which
is the standalone tuple form above — so a single compile path
handles all three surfaces via `normalizeOperableExpressionInput`.

## Behavior

- The source expression is evaluated in one slot. The slot reuses its
  instance while the expression type stays the same.
- The callback runs only when the resolved value or the callback changes
  (by reference). A new callback runs on the latest value without
  evaluating `from` again.
- The result is shared with `abortableShareReplay()`.
