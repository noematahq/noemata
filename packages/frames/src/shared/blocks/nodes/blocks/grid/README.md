# @block/grid

A CSS-grid layout block. Items are `WithBlock` entries with optional
positioning props. The grid reducer handles items inline.

Each row has the fixed height set by `row_height`. A cell's height is its row
span multiplied by `row_height`, plus gaps. Cells clip their contents. Use
`@block/stack`, `@block/row`, or `@block/column` when the container should size
to its content.

## Usage

```ts
// Array shorthand — auto-placed by CSS grid
{ '@block/grid': [{ '@block/text': 'A' }, { '@block/text': 'B' }] }

// Explicit props with spans
{
  '@block/grid': {
    cols: 12,
    gap: 'md',
    items: [
      { cols: 6, rows: 4, '@block/text': 'Left' },
      { cols: 6, rows: 4, '@block/text': 'Right' },
    ],
  },
}

// Explicit x/y coordinates (0-indexed)
{
  '@block/grid': {
    cols: 12,
    items: [
      { x: 0, y: 0, cols: 4, rows: 3, '@block/text': 'Placed' },
    ],
  },
}

// Per-item span defaults: four equal 4×2 tiles without repeating `cols`/`rows`
{
  '@block/grid': {
    cols: 12,
    defaultCols: 4,
    defaultRows: 2,
    items: [
      { '@block/stat': { title: 'A', value: 1 } },
      { '@block/stat': { title: 'B', value: 2 } },
      { '@block/stat': { title: 'C', value: 3 } },
    ],
  },
}

// Nested grids: a cell's child can itself be a @block/grid
{
  '@block/grid': {
    cols: 12,
    items: [
      {
        cols: 6,
        rows: 6,
        '@block/grid': {
          cols: 6,
          items: [{ cols: 6, rows: 3, '@block/text': 'inner' }],
        },
      },
    ],
  },
}
```

## Props

| Prop           | Type                   | Default | Description                                          |
| -------------- | ---------------------- | ------- | ---------------------------------------------------- |
| `items`        | `BlockGridItemEntry[]` | —       | Grid items (required)                                |
| `cols`         | `number`               | `12`    | Number of grid columns                               |
| `gap`          | `Size`                 | `md`    | Gap between cells (`xs` / `sm` / `md` / `lg` / `xl`) |
| `row_height`   | `Rows`                 | `26r`   | Fixed height per row (cell = `rows × rowHeight`)     |
| `default_cols` | `number`               | `1`     | Column span for items that omit `cols`               |
| `default_rows` | `number`               | `2`     | Row span for items that omit `rows`                  |

Each `BlockGridItemEntry` is `WithBlock<{ x?, y?, cols?, rows? }, Block>`:

| Prop   | Type     | Default        | Description              |
| ------ | -------- | -------------- | ------------------------ |
| `x`    | `number` | auto           | Column start (0-indexed) |
| `y`    | `number` | auto           | Row start (0-indexed)    |
| `cols` | `number` | `default_cols` | Column span              |
| `rows` | `number` | `default_rows` | Row span                 |

## Auto-Placement

Items without explicit `x`/`y` are placed by CSS grid in document
order, wrapping when the current row is full. Every row is `row_height`
pixels tall, so `rows` translates directly to a cell's pixel height.

## Nesting

A grid item's child can be another `@block/grid`. The inner grid is an
independent fixed-height grid laid out inside the cell, with its own
`cols` / `row_height` / `default_cols` / `default_rows`. Size the outer
cell's `rows` so the inner grid's total height fits, since the cell
clips overflow.
