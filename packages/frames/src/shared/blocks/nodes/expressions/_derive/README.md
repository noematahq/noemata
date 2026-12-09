# `@expr/_derive`

Appends typed columns to a table, computed by one JavaScript callback per
row. The callback receives the input row (columns by name) and its index and
returns the values of the declared output columns keyed by name; a key it
leaves out is a `null` cell. Each column is built as the Arrow type declared
for it, so a query step after this one reads typed columns.

The leading underscore marks a private, **programmatic-only** expression:
neither the callback nor an Arrow `DataType` can be written in a document.
It is the table counterpart of `@expr/_fn`, for a per-row computation that
sits between two query steps in a pipeline (a state machine's transition
over a joined row, for example) without leaving the expression graph.

## Schema

```ts
type ExprDeriveFnRow = (row: Record<string, unknown>, index: number) => Record<string, unknown>;
type ExprDeriveFnInputProps = { columns: Record<string, DataType>; row: ExprDeriveFnRow };
type ExprDeriveFnInput = OperableExpressionInput<ExprDeriveFnInputProps>;
//   = [Expression, { columns, row }] | { from: Expression; columns; row }
```

## Example

Operator form inside `@expr/pipeline`:

```ts
const pipeline = {
  '@expr/pipeline': [
    { '@expr/query': { from: 'readings', select: ['service', 'value'] } },
    {
      '@expr/_derive': {
        columns: { level: utf8(), breached: bool() },
        row: (row) => ({ level: row.value > 10 ? 'critical' : null, breached: row.value > 10 }),
      },
    },
  ],
};
```

## Behavior

- A changed `columns` or `row` re-runs the callback on the latest source table. The source slot is updated without re-evaluating an unchanged `from` expression.
- `row` is called once per input row, whatever the number of declared columns, and the columns are built in that same pass; the input is not re-read per column.
- A column name that already exists on the input is an error.
