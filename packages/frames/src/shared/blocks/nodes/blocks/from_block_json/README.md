# `@block/from_block_json`

Renders a block or a list of blocks that an expression returns, given as a value
or as JSON text. `null`, a missing value, and an empty list render nothing, or
the `empty` state of the `{ value, empty }` form. Any other value fails with
`InvalidBlockJSONError`.

```json
{ "@block/from_block_json": { "@expr/get": "workflow.GuideBlock" } }
```

```json
{
  "@block/from_block_json": {
    "value": { "@expr/get": "workflow.GuideBlock" },
    "empty": "No guide for this workflow."
  }
}
```

Returned blocks run with the viewer's database access and page context. Their
queries, state writes, and template uses take effect. Use values from workspace
files. Relative refs in returned blocks are not resolved against a file.

Blocks equal to the previous value keep their identity, so a source that
re-emits an equal object does not reduce the children again.
