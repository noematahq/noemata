# @block/box

A layout block that wraps a single child block with `width`/`height` sizing,
inner padding, and an optional tinted surface.

## Usage

```ts
// Shorthand — wraps content (auto sizing)
{ '@block/box': { '@block/text': 'content' } }

// With padding
{ '@block/box': { padding: 'md', '@block/text': 'padded content' } }

// Fixed size: 80 columns wide and 12 rows tall
{ '@block/box': { width: '80c', height: '12r', '@block/text': 'sized' } }

// Fill the remaining space along the parent flex container's main axis
{ '@block/box': { height: 'fill', block: { '@block/text': 'fills the column' } } }

// Tinted surface with a border
{ '@block/box': { background_color: 'warning', border: true, padding: 'md', '@block/text': 'paused' } }

// Fixed height that scrolls content taller than 12 rows
{ '@block/box': { height: '12r', overflow: 'scroll', '@block/text': 'long description' } }

// Explicit block property
{ '@block/box': { height: 'fill', block: { '@block/text': 'content' } } }
```

## Props

Uses `WithBlock<BoxProps, Block>`:

| Prop               | Type                         | Default     | Description                                                     |
| ------------------ | ---------------------------- | ----------- | --------------------------------------------------------------- |
| `width`            | `Width`                      | `'auto'`    | Width sizing                                                    |
| `height`           | `Height`                     | `'auto'`    | Height sizing                                                   |
| `max_width`        | `ExpressibleColumns`         | —           | Largest width                                                   |
| `max_height`       | `ExpressibleRows`            | —           | Largest height                                                  |
| `padding`          | `ExpressibleSpacing`         | `'none'`    | Inner padding around the child                                  |
| `color`            | `ExpressibleTextColor`       | —           | Text color; replaces the surface's text color                   |
| `background_color` | `ExpressibleBackgroundColor` | `'default'` | Tinted surface; see below                                       |
| `border`           | `ExpressibleBoolean`         | `false`     | Inset 1px border one step from the fill; needs a tinted surface |
| `overflow`         | `'scroll' \| 'fade'`         | —           | Scrolls, or clips and fades, content taller than a fixed height |

A `background_color` other than `default` sets a Chakra `colorPalette` and fill.
`error`, `warning`, `success`, and `info` use the `subtle` fill
(`colorPalette.subtle` with `colorPalette.fg` text). `muted` uses the gray
`subtle` fill and `inverted` the gray `solid` fill (`colorPalette.solid` with
`colorPalette.contrast` text). The box sets `--surface-accent`, a color one step
from the fill that the border and Markdown code use, and provides the palette to
buttons through `TintedSurfaceContext`.

`Width = 'auto' | 'fill' | Columns` and `Height = 'auto' | 'fill' | Rows`:

- `'auto'` — size to content.
- `'fill'` — grow to fill the space remaining after siblings along the parent
  flex container's main axis (`flex: 1`). Requires a flex parent.
- `Columns` (`` `${number}c` ``, e.g. `'80c'`) and `Rows` (`` `${number}r` ``,
  e.g. `'12r'`) — counts of 4px steps.

## Element Output

`@element/box` with:

- `width?: Width` / `height?: Height` — present only when set
- `padding: Spacing` — resolved inner padding (defaulted to `none`)
- `color?: TextColor` / `backgroundColor?: BackgroundColor` — present when authored
- `border?: true` — present when `border` resolves `true`
- `overflow?: 'scroll' | 'fade'` — present when `overflow` is authored
- `role?: 'note'` — not authored; set by `@block/banner`
- `children: Block` — the child block
