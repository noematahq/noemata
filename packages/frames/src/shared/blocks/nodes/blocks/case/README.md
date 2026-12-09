# `@block/case`

Renders the block that a case selects. The input is a `lookup` or `when` case,
as in [`@expr/case`](../../expressions/case/README.md), whose results are
blocks.

The case blocks are written in the file. To render blocks that an expression
returns, use [`@block/from_block_json`](../from_block_json/README.md).

## Schema

```ts
type BlockCaseInput = CaseInput<Block>;
```

## Examples

### String discriminant

```json
{
  "@block/case": {
    "lookup": {
      "from": { "@expr/get": "status" },
      "cases": { "ok": { "@block/badge": "Healthy" }, "error": { "@block/badge": "Down" } },
      "default": { "@block/text": "Unknown" }
    }
  }
}
```

### Boolean discriminant

Boolean values in context are matched against `"true"` and `"false"` keys.

```json
{
  "@block/case": {
    "lookup": {
      "from": { "@expr/get": "is_active" },
      "cases": { "true": { "@block/text": "Active" }, "false": { "@block/text": "Inactive" } }
    }
  }
}
```

### Empty result

`empty` holds for `null`, no value, `''`, a table without rows, an array
without items, a row without cells, and a one-cell row or one-column,
one-row table whose cell is `null` or `''`.

```json
{
  "@block/case": {
    "when": {
      "from": { "@expr/get": "visible" },
      "branches": [{ "is": { "empty": {} }, "then": { "@block/text": "No measures match" } }],
      "else": { "@block/table": { "from": { "@expr/get": "visible" } } }
    }
  }
}
```

## Behavior

- Matching, `null`, `default`, and `else` follow [`@expr/case`](../../expressions/case/README.md).
- The reducer wraps each block in `@expr/literal` and compiles the case as an
  `@expr/case`, so the selected block reaches the node as written.
- The selected case renders without a visible wrapper.
- For an interactive segmented control that _writes_ the value a
  `@block/case` reads, see [`@block/switch`](../switch/README.md).
