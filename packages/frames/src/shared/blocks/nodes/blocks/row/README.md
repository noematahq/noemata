# `@block/row`

Lays out children horizontally by delegating to `@block/stack` with `direction: 'row'`.

## Input

`BlockRowInput = Block[] | BlockRowProps`

Shares the box options (`width`/`height`/`padding`) and flex options
(`gap`/`align_items`) with `@block/stack`:

- `gap?: ExpressibleSpacing` — spacing between items
- `align_items?: AlignItems` — cross-axis alignment
- `padding?: ExpressibleSpacing` — inner padding
- `width?: Width` / `height?: Height` — box sizing
- `items: Block[]` — required list of child blocks

## Examples

```json
{ "@block/row": [{ "@block/text": "left" }, { "@block/text": "right" }] }
{ "@block/row": { "gap": "lg", "items": [{ "@block/text": "left" }, { "@block/text": "right" }] } }
```

## Reducer

- Normalizes array shorthand into `{ items }`.
- Reads the box and flex options.
- Delegates to `@block/stack` with `{ direction: 'row', ...options, items }`.
