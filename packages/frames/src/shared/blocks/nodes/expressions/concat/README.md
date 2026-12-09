# `@expr/concat`

Concatenates the array-valued resolutions of two or more expressions
into a single flat array.

## Schema

```ts
type ExprConcatInput = [Expression, Expression, ...Expression[]];
```

The schema requires at least two expressions.

## Examples

```json
{
  "@expr/concat": [{ "@expr/get_context": "primary" }, { "@expr/get_context": "secondary" }]
}
// primary = ['a','b'], secondary = ['c'] → ['a','b','c']
```

## Behavior

- Each input expression is evaluated in its own positional slot. Inputs are
  expected to resolve to arrays.
- The outputs are combined with `combineLatest`, then flattened one level
  (`Array.prototype.flat()`).
- A changed input replaces only its slot. Other inputs keep their instances.
- Re-emits whenever any of the source arrays changes.
