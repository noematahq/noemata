# `@block/stack`

Lays out children in a row or column.

## Input

`BlockStackInput = BlockStackProps`

Props: `{ direction: StackDirection, gap?: Spacing, align_items?: AlignItems, width?: Width, height?: Height, items: Block[] }`.

Both `direction` and `items` are required. `width` accepts `auto`, `fill`, or a
column count such as `'60c'`. `height` accepts `auto`, `fill`, or a row count
such as `'24r'`. `fill` grows along the main axis of a parent flex container.

## Examples

```json
{ "@block/stack": { "direction": "column", "items": [{ "@block/text": "first" }, { "@block/text": "second" }] } }
{ "@block/stack": { "direction": "row", "gap": "md", "items": [{ "@block/text": "left" }, { "@block/text": "right" }] } }
```

## Reducer

- Produces `@element/stack` with `{ direction, gap?, width?, height?, children }`.
- Sets `tracked: true` when a column stack contains a direct `@block/progress` child.
