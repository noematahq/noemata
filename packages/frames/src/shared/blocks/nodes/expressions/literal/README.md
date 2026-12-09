# `@expr/literal`

Wraps a constant value in an `Observable`. No context dependency.

## Examples

```json
{ "@expr/literal": 42 }
{ "@expr/literal": "hello" }
{ "@expr/literal": { "key": "value" } }
```

## Instance

- Emits `of(input)`, including input that looks like an expression.
- Input/output types: `ExpressionInstance<unknown, unknown>`.
