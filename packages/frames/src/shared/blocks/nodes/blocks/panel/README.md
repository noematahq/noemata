# @block/panel

A Card-based layout block with a title, optional description, and body content.

## Title

The `title` prop takes the input of `@block/text`. The reducer renders it as an
`@block/text` in `md` text on one line, unless the title sets its own props. Set
`icon` on the title for an icon before it.

## Named Children Slots

The panel element uses named children slots (record-shaped children):

- `title` — an `@block/text`
- `aside` — optional block rendered right-aligned in the header, opposite the
  title (controls that modify the panel's content, e.g. a breakdown switcher)
- `body` — the panel's main content

The component receives these slots as React elements: `{ title?, aside?, body }`.

## Usage

```ts
// String title
{ '@block/panel': { title: 'Settings', '@block/text': 'Body content' } }

// With description
{ '@block/panel': { title: 'Settings', description: 'Manage settings', '@block/text': 'Body' } }

// Title with its own props
{ '@block/panel': { title: { text: 'Active', icon: 'circle-check' }, '@block/text': 'Body' } }

// Expression title
{ '@block/panel': { title: { '@expr/literal': 'Dynamic' }, '@block/text': 'Body' } }

// Explicit block property for body
{ '@block/panel': { title: 'Panel', block: { '@block/column': [...] } } }
```

## Props

Uses `WithBlock<PanelProps, Block>`, so it carries the shared box options
alongside its own. `padding` is the panel's inner inset; `gap` is the space
between the header and the body — the two are independent (neither derives from
the other).

| Prop              | Type                        | Default       | Description                                                                                   |
| ----------------- | --------------------------- | ------------- | --------------------------------------------------------------------------------------------- |
| `title`           | `PanelTitle`                | —             | Panel title (optional)                                                                        |
| `description`     | `ExpressibleString`         | —             | Text shown in an info-icon tooltip beside the title                                           |
| `aside`           | `Block`                     | —             | Header controls, right-aligned                                                                |
| `link`            | `LinkTarget`                | —             | Links the title using an `@block/link` target, without a text child                           |
| `chrome`          | `boolean`                   | `true`        | `false` drops the background, border, and inset                                               |
| `padding`         | `ExpressibleSpacing`        | `lg` / `none` | Inner inset; defaults to `none` when `chrome` is `false` or on an elevated surface            |
| `gap`             | `ExpressibleSpacing`        | `md`          | Space between the header and body                                                             |
| `justify_content` | `ExpressibleJustifyContent` | —             | Distributes free vertical space around the header and body; the body takes its content height |
| `width`           | `Width`                     | —             | Box width                                                                                     |
| `height`          | `Height`                    | `fill`        | Box height (fills its grid cell)                                                              |

A panel inside a drawer body or another panel drops its background and border. Its inset defaults to `none`, unless the block sets `elevatedPadding`; an authored `padding` takes precedence.

## Element Output

`@element/panel` with:

- `children.description?: Block` — a childless `@block/tooltip` carrying the description, rendered as an info icon after the title
- `chrome: boolean` — whether the card surface (background, border) renders
- `iconType?: IconType` — icon before the title; present when `icon_type` is authored
- `padding: Spacing` / `gap: Spacing` — resolved inset and header↔body spacing
- `elevatedPadding?: Spacing` — inset on an elevated surface: `none` unless the block sets its own; omitted when `padding` is authored or `chrome` is `false`
- `justifyContent?: JustifyContent` — vertical distribution of free space around the header and body; omitted when `justify_content` is unauthored
- `width?: Width` / `height?: Height` — resolved box sizing
- `link?: ResolvedLinkTarget` — target of the title link; omitted when unauthored or empty
- `children: { title?: Block; aside?: Block; body: Block }` — named children slots
