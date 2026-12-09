---
title: 'Layout & containers'
description: 'Blocks that arrange and group other blocks — stacks, grids, panels, tabs, drawers.'
---

Layout blocks don't draw data; they decide where everything sits. There are two layout systems:

- **`@block/grid`** is a fixed, pixel-height grid. Use it for the top-level arrangement of a dashboard, where charts and panels hold a stable position and don't reflow as data loads.
- **`@block/stack`** (and its `@block/row` / `@block/column` shorthands) is flow layout — it sizes to its content and flows. Use it _inside_ a grid cell, to line up a handful of controls, or to stack a label above a value.

`@block/box`, `@block/panel`, `@block/stack`, `@block/row`, and `@block/column` use `width`, `height`, and `padding`. `width` accepts `auto`, `fill`, or a column count such as `"60c"`; `height` accepts `auto`, `fill`, or a row count such as `"24r"`. Each row or column count represents 4px. Grid uses `cols`, `rows`, and `row_height` instead. Container children go in `items`; single-child containers accept a child inline or under `block`. See the [block reference](../../reference/block-reference.md) for all props.

`@block/box`, `@block/stack`, `@block/row`, and `@block/column` also take `color` and `background_color`. `background_color` uses the `@block/badge` palette:

- `error`, `warning`, `success`, and `info` fill the container with the palette's subtle surface and color its text with the palette's foreground.
- `muted` uses the gray subtle surface.
- `inverted` uses the gray solid surface with contrasting text.
- `default` (omitted) leaves the container untinted.

Inside a tinted container, buttons without a `background` take their fills from the palette: `primary` fills with the palette's solid color, and `secondary` renders as an outline. Markdown code uses a background one step from the surface. Table cells and rows with a `background_color` use the same surfaces.

`color` sets the text color of children that do not set their own color, using the `@block/text` palette (`default`, `muted`, `inverted`, `error`, `warning`, `success`). It replaces the surface's text color.

`@block/box` also takes `border`. With a `background_color` other than `default`, `border: true` draws a 1px border inside the box, one step from the fill: darker in light mode, lighter in dark mode. The border doesn't change the box size.

`@block/box` also takes `max_width` and `max_height`, with a column or row count such as `"80c"` or `"12r"`.

`@block/box` also takes `overflow`, with the same values as a panel's `content_overflow`: `scroll` scrolls content taller than the box's `height` or `max_height`, and `fade` clips it and fades out its bottom edge. Content that fits isn't faded. Without `overflow`, content taller than a fixed `height` overflows the box visibly. Use it for a description of variable length above rows that must line up across cards:

```json
{
  "@block/box": {
    "height": "12r",
    "overflow": "scroll",
    "@block/text": { "text": "A description that may wrap to several lines.", "size": "sm" }
  }
}
```

```json
{
  "@block/row": {
    "padding": "sm",
    "background_color": "warning",
    "justify_content": "space-between",
    "items": [
      { "@block/text": "checkout" },
      { "@block/badge": { "title": "2 firing", "color": "warning" } }
    ]
  }
}
```

## `@block/box`

The layout primitive: one child, with sizing (`width`, `height`) and inner `padding`. Reach for it when you just need to pad something, cap a width, or make a child fill its parent. Everything else here builds on these same props.

```json
{ "@block/box": { "padding": "md", "@block/text": "padded content" } }
```

## `@block/stack`, `@block/row`, `@block/column`

Flow layout in one direction. `@block/stack` takes a `direction`; `@block/row` and `@block/column` are the same thing with the direction baked in (and they accept a bare array of children). Beyond the box props they add `gap` between children, `align_items` (`'start' | 'center' | 'end'`) for cross-axis alignment, and `justify_content` (`'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly'`) for main-axis distribution — e.g. `justify_content: "end"` on a `@block/row` pushes a control to the far edge.

`gap` and `padding` accept `none`, `xs` (4px), `sm`, `md`, `lg`, `xl`, or `2xl`. `@block/row` and `@block/stack` with `direction: "row"` also accept `2xs` (2px) for `gap`. Columns and padding do not accept `2xs`.

A `@block/column` that holds `@block/progress` blocks directly gives them three shared columns (`prepend`, bar, `append`), so the bars of consecutive rows line up. Other children of that column span all three columns and lay out as before.

Set `divider: true` to draw a rule between rendered children, in the middle of the `gap` on either side: a horizontal rule in a column, a vertical rule in a row. Empty children, such as a `@block/case` branch that resolves to a `@block/fragment`, do not get a rule of their own. The rule takes no space along the stack's direction and adds no padding to its children, so a child with a fixed `height` retains its full content area. When `justify_content` distributes free space, such as `space-between`, the rule sits halfway between the two children.

Use it for the small pieces: a strip of controls, a stat with a label above it, the contents of one grid cell.

```json
{
  "@block/stack": {
    "direction": "row",
    "gap": "md",
    "align_items": "center",
    "items": [{ "@block/text": "left" }, { "@block/text": "right" }]
  }
}
```

```json
{ "@block/row": [{ "@block/text": "left" }, { "@block/text": "right" }] }
```

Every one of these — `width`, `height`, `padding`, `color`, `background_color`, `border`, `gap`, `align_items`, `justify_content`, `divider` — takes an [expression](../expressions/index.md), so a container reshapes itself instead of being duplicated per shape: a drawer that widens for a detail view, a strip that stacks tight when a density control says `compact`.

```json
{
  "@block/stack": {
    "direction": "row",
    "gap": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "density" },
          "cases": { "compact": "xs" },
          "default": "md"
        }
      }
    },
    "align_items": { "@expr/get_context": "align" },
    "items": [{ "@block/text": "left" }, { "@block/text": "right" }]
  }
}
```

## `@block/grid`

The top-level dashboard layout is a fixed-height grid with 12 columns by default. Items declare their `cols` and `rows` spans and optional `x` and `y` positions. Set `row_height` to a row count such as `"26r"` to set each row's height. Use grid for dashboards with charts, tables, or panels in separate cells.

```json
{
  "@block/grid": {
    "cols": 12,
    "items": [
      { "cols": 12, "rows": 1, "@block/query_bar": {} },
      {
        "cols": 6,
        "rows": 4,
        "@block/plot": {
          "line_y": { "from": "requests", "y": "p95", "title": "Latency" }
        }
      },
      {
        "cols": 6,
        "rows": 4,
        "@block/plot": {
          "line_y": { "from": "requests", "y": "errors", "title": "Errors" }
        }
      }
    ]
  }
}
```

**The grid is responsive, and spans are proportional.** The column count follows the width of the grid's own container rather than the viewport, stepping 1 → 2 → 4 → your authored `cols` as it widens, and never exceeding what you authored (a `cols: 2` grid tops out at 2). An item's span scales with it: `cols: 3` of 12 is a quarter of the row, so it stays a quarter at every step rather than spanning past the columns a narrow container has. Author the span you want when there's room and the rest follows.

**Put a panel in a grid when its height doesn't depend on its data.** Charts, stats and treemaps fill whatever cell they're given, and a paginated table has a known page height — those belong on the grid, where every row is a fixed height and the page stops reflowing as panels load. Keep a panel content-sized when its height _is_ the data: a header strip, or a short inventory whose row count varies (author `content_height: "auto"` on the table and leave it in a `@block/column`). Sizing a cell to a table means matching it to the page — too small hides rows behind an inner scrollbar, too large leaves dead space in the card.

Set `"collapse": false` when the grid's _shape_ matters more than its contents — a matrix of compact sparklines, a keypad. Such a grid renders its `cols` columns at every width instead of stacking into one column when its container is small — the right behavior for a dense block sitting inside a narrow panel.

`x` / `y` pin an item to a specific track, so they only apply where the full authored column track exists — anywhere narrower the item auto-places. **Prefer authoring order to pins:** items placed in reading order reproduce most layouts on their own and degrade correctly, whereas a pinned layout silently loses its arrangement below the widest step.

## `@block/panel`

A titled card — a heading, an optional description, and a border that separates its body from its neighbours.

Every [visualization block](visualization.md) is already a panel: it renders inside a card by default and takes the panel props (`title`, `description`, `chrome`, …) directly, so you rarely wrap a chart or table in `@block/panel` yourself (see [Panels](visualization.md#panels)). Reach for `@block/panel` directly when the body is **not** a single visualization — wrapping a `@block/stack`, some text, or several blocks in one card:

```json
{
  "@block/panel": {
    "title": { "text": "Settings", "icon": "settings" },
    "description": "Manage settings",
    "@block/text": "Body content"
  }
}
```

Like a visualization block, `@block/panel` accepts an optional top-level [`id`](visualization.md#panels) — a stable, view-unique name the runtime can address and inspect it by.

## `@block/tabs` and `@block/accordion`

Progressive disclosure for when there's more than fits on one screen. Use **tabs** to show one view at a time behind a tab bar (overview / details / logs); use an **accordion** to stack collapsible sections the reader can open independently.

`@block/tabs` takes one arm, `tabs`, holding `items` — a map of tab id to `{ title, <child> }`, where the child is an inline `@block/*` key or an explicit `block`.

```json
{
  "@block/tabs": {
    "tabs": {
      "items": {
        "overview": { "title": "Overview", "@block/text": "Overview content" },
        "details": { "title": "Details", "@block/text": "Details content" }
      }
    }
  }
}
```

`selected` binds which tab is current, and holds the `id`. Omit it and the selection is local state starting on the first tab; give it `@expr/url_state` to put the tab in the URL so a link can land on it, or `@expr/context_state` to share it with the rest of the page.

```json
{
  "@block/tabs": {
    "tabs": {
      "selected": {
        "@expr/url_state": {
          "key": "section",
          "schema": { "type": "string" },
          "defaults": "overview"
        }
      },
      "items": {
        "overview": { "title": "Overview", "@block/text": "Overview content" },
        "details": { "title": "Details", "@block/text": "Details content" }
      }
    }
  }
}
```

A second arm, `links`, makes the strip navigate instead of toggling in place. Each item is a frame target in [`@block/link`](content-and-media.md#blocklink)'s grammar — `route` or `frame_id`, carrying the tab's `title` — and the required child is the slot underneath. Every frame in the set carries the same strip, and whichever one the reader is on is the one that marks; there is no `selected`, because the frame being rendered already settles it.

```json
{
  "@block/tabs": {
    "links": {
      "items": [
        { "route": { "route": "services/{ServiceName}", "title": "Overview" } },
        { "route": { "route": "services/{ServiceName}/latency", "title": "Latency" } }
      ],
      "@block/use": "@frames/services/{ServiceName}/tabs.templates.json#/block/body"
    }
  }
}
```

A `to` (URL) arm is deliberately not offered here: a strip picks its current trigger by comparing targets against the route being rendered, and a URL names no route to compare. The deepest target containing the live route wins, so a strip entry stays marked while the reader is on a route nested below it, and only the most specific one marks.

A third arm, `children`, is the strip over a page's [sections](../../reference/frame-schema.md#sections). Each entry names a key in the page's `routes.children`, which supplies the trigger's title and its URL, and the strip's child is the [`@block/outlet`](composition-and-reuse.md#blockoutlet) those sections render into — so the whole page is this one block.

```json
{ "@block/tabs": { "children": ["overview", "traces"] } }
```

On an inherited page such as `services/checkout/+/detections`, section links retain the host prefix (`services/checkout/+/detections/overview`). The strip marks the section rendered under that host, including the default section at the page's own URL.

Reach for `links` instead when the sections belong to different pages, or when the outlet has to sit somewhere the strip is not.

`@block/accordion` takes `items` as a map of id to `{ title, <child> }`, and `multiple` (default `true`) decides whether more than one section can be open at once. Each item also accepts these fields:

- `title` — a string, a block such as a row of badges, or an expression resolving to either.
- `aside` — a block rendered at the end of the item's header, outside the toggle.
- `open` — whether the item starts expanded. It defaults to `true`, or to `true` for the first item only when `multiple` is `false`. A viewer's toggle holds until the value of `open` changes.

```json
{
  "@block/accordion": {
    "items": {
      "overview": { "title": "Overview", "@block/text": "Overview content" },
      "details": {
        "title": { "text": "Details", "icon": "list" },
        "aside": { "@block/text": "12 ms" },
        "open": false,
        "@block/text": "Details content"
      }
    }
  }
}
```

## `@block/steps`

A vertical stepper for flows that span pages, such as choosing a template before filling in a form. `current` is the index of the current step. Earlier steps are done; later steps are upcoming. Each step has a `title`, an optional `description`, and an optional child block. The current step shows its description and child block. A done step shows its child block as a summary. When `edit` is set and resolves, a pencil button opens its link target. An upcoming step shows its description. Its child block doesn't run until the step becomes current.

```json
{
  "@block/steps": {
    "current": 0,
    "steps": [
      {
        "title": "Template",
        "description": "Choose the template the new entry uses.",
        "@block/use": {
          "ref": "@frames/@core/manage.templates.json#/block/template_list",
          "params": { "kind": "workflow" }
        }
      },
      { "title": "Entry", "description": "Choose the file and name for the new entry." },
      { "title": "Configure", "description": "Set the template's parameters." }
    ]
  }
}
```

Use [`@block/form`](inputs-and-controls.md#blockform)'s `completed_steps` on the page that continues the flow, so its wizard shows the same earlier steps as done.

## `@block/sidebar`

A collapsible side panel — a nav rail, a filter column, a legend you can tuck away. It holds one child (inline or under `block`), starts collapsed by default, and keeps its body mounted while collapsed so reopening it doesn't re-run queries. `open` binds the collapsed state (give it an `@expr/state` seeded `true` to start open); `title` labels the panel and `icon` (Lucide, default `square-arrow-right`) sets the toggle. It also takes the box sizing props (`width`, `height`, `padding`).

```json
{
  "@block/sidebar": {
    "title": "Filters",
    "@block/facet": { "field": "ServiceName" }
  }
}
```

## `@block/layers`

Stacks children on top of each other instead of next to each other. The first child sets the size and sits at the back; each later child is stretched over it, in array order. Reach for it to overlay an annotation, a badge, or a control on a chart.

```json
{
  "@block/layers": [
    { "@block/plot": { "line_y": { "from": "requests", "y": "count()" } } },
    { "@block/badge": { "title": "Live", "color": "success" } }
  ]
}
```

## `@block/drawer`

Pushes detail off to the side without leaving the page — a slide-out panel opened from a `@block/button` or a `@block/table` row (see their `click`). Its open/closed state is a bound boolean; the authored form pairs that state with the panel's content.

```json
{
  "@block/drawer": [{ "@expr/state": false }, { "title": "Details", "@block/text": "Drawer body" }]
}
```

## `@block/fragment`

Returns several blocks where one is expected, without adding a wrapper element to the layout. Handy when a template or a branch needs to emit a list of siblings into its parent.

```json
{ "@block/fragment": [{ "@block/text": "First" }, { "@block/text": "Second" }] }
```

An `id` alongside a single child names that subtree with a declared node id without adding anything to the layout — for a child block that has no `id` prop of its own:

```json
{
  "@block/fragment": {
    "id": "recent_activity",
    "@block/column": [{ "@block/text": "Recent" }, { "@block/table": { "from": "activity" } }]
  }
}
```

A fragment does not take an expression. Use [`@block/case`](control-flow.md#blockcase) to choose among blocks written in the file, and [`@block/from_block_json`](composition-and-reuse.md#blockfrom_block_json) to render blocks that an expression returns.

Declared ids must be unique wherever the nodes can mount together, so a shared template used more than once must not declare a literal `id` itself. To name a template instance, use [`@block/use`](composition-and-reuse.md)'s own `id` rather than wrapping it here.
