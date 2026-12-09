# `@expr/case`

Selects a result by testing an expression. A `lookup` matches its value
against keys; a `when` tests conditions in order.

## Schema

```ts
type ExprCaseInput =
  | {
      lookup: {
        from: Expression;
        cases?: Record<string, Expressible>;
        null?: Expressible;
        default?: Expressible;
      };
    }
  | {
      when: {
        from?: Expression;
        branches: { from?: Expression; is: ExprCaseCondition; then: Expressible }[];
        else?: Expressible;
      };
    };

type ExprCaseCondition =
  | { equals: string | number | boolean }
  | { in: (string | number | boolean)[] }
  | { null: {} }
  | { empty: {} }
  | { not: ExprCaseCondition }
  | { all: ExprCaseCondition[] }
  | { any: ExprCaseCondition[] };
```

## Examples

### Lookup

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

### Conditions

```json
{
  "@expr/case": {
    "when": {
      "from": { "@expr/get": "cluster" },
      "branches": [
        { "is": { "null": {} }, "then": "local" },
        {
          "from": { "@expr/get": "replicas" },
          "is": { "not": { "equals": 1 } },
          "then": "replicated"
        }
      ],
      "else": "single"
    }
  }
}
```

## Behavior

- A lookup, `equals`, `in`, and `null` read a `from` that resolves to a
  scalar, a `Row` with one cell, an array or typed array with at most one
  item, or a `Table` with one column and at most one row. A `Table` without
  rows, an array or typed array without items, `null`, and `undefined` have no
  value. For example, `@expr/get` returns an empty array for `"run.Outcome"`
  when a `limit: 1` query matches no rows. Other values fail with
  `ExprCaseValueError`.
- `empty` holds for `null`, `undefined`, `''`, a `Table` without rows, an
  array or typed array without items, and a `Row` without cells. A `Row` with
  one cell or a `Table` with one column and one row is empty when its cell is
  `null` or `''`. `empty` accepts any table, row, array, or scalar, and fails
  with `ExprCaseValueError` for other objects. A condition such as
  `{ "any": [{ "empty": {} }, { "equals": 0 }] }` reads the scalar only if
  `empty` does not hold.
- A value matches a lookup key, or an `equals`/`in` option, with the same
  text. A numeric `0`/`1` also matches `"false"`/`"true"`, and a boolean also
  matches `"0"`/`"1"` (ClickHouse returns booleans as `UInt8`). A string matches
  only its own text.
- A lookup selects `null` when there is no value, and `default` when no key
  matches or when there is no value and `null` is absent. A `when` without a
  matching branch selects `else`. Without a fallback, the case resolves to
  `undefined`.
- Lookup keys match only authored keys. A value such as `toString` or
  `constructor` selects `default` unless that key is present in `cases`.
- A `when` branch without `from` tests the `when` case's `from`; a case
  without either fails with `ExprCaseBranchFromError`.
- Every `from` expression is subscribed. Only the selected result is
  subscribed, and selecting the result already shown does not rerun its query.
- `from` expressions use the context where the case was compiled, including
  any `@expr/context` overlay such as a table row's fields.
