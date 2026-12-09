# `@block/foreach`

Repeats a template block for each row of `from` inside the selected container.
Each item can bind the row and its index into context.

## Schema

```ts
type BlockForeachInput =
  | { column: WithBlock<ForeachIteration & BoxStyleProps & StackLayoutProps, Block> }
  | { row: WithBlock<ForeachIteration & BoxStyleProps & RowLayoutProps, Block> }
  | { stack: WithBlock<ForeachIteration & BoxStyleProps & RowLayoutProps & { direction }, Block> }
  | { grid: ForeachIteration & BlockGridLayoutProps & { item: BlockForeachGridItem } }
  | { fragment: WithBlock<ForeachIteration & { key?: string }, Block> };

type ForeachIteration = { from: ExpressibleDataTable; as?: As<'row' | 'index'> };
```

## Examples

A column with one text per row:

```json
{
  "@block/foreach": {
    "column": {
      "from": { "@expr/get_context": "services" },
      "as": "service",
      "gap": "sm",
      "@block/text": { "text": { "@expr/handlebars": "{{service.ServiceName}}" } }
    }
  }
}
```

A grid with one cell per row:

```json
{
  "@block/foreach": {
    "grid": {
      "from": { "@expr/get_context": "measures" },
      "as": "measure",
      "cols": 3,
      "item": { "rows": 1, "@block/text": { "@expr/get": "measure.Title" } }
    }
  }
}
```

## Context variables

Each iteration can bind the outputs `row` (the current row) and `index` (its
zero-based position). `as` takes the forms used by `@block/table`: a string
binds only `row` under that key, a list binds the listed outputs under their
own names, and a map such as `{ "row": "service", "index": "i" }` renames
outputs. Without `as`, both outputs bind under their own names.

## Behavior

- An expression or inline data is compiled as written, so an array keeps its
  elements and their identity. A table name or a query goes through
  `toDataTableExpression` and binds the table's records.
- `column`, `row`, and `stack` delegate to `@block/stack` with the variant's
  container props and one item per row. `grid` delegates to `@block/grid` with
  one cell per row. Each cell takes its `cols` and `rows` from `item`.
  `fragment` resolves to an `@element/fragment` containing the items.
- Each item keeps its block state while its row index remains. When rows
  change, existing indexes read the new row, new indexes create items, and
  removed indexes dispose their items.
- In the `fragment` variant, `key` names a row field that identifies an item
  instead of the row index. The field's string value identifies the item. An
  item keeps its block state while a row with its key value remains, at any
  position. A new key value creates an item, and a removed key value disposes
  its item. A missing value throws
  `MissingForeachKeyError`, and a repeated value throws
  `DuplicateForeachKeyError`.
