---
title: 'Content & media'
description: 'Blocks for text and static content — Markdown, code, icons, badges, banners, tooltips, links.'
---

These blocks render text, code, icons, badges, banners, tooltips, and links. Many accept a bare string as shorthand. See the [block reference](../../reference/block-reference.md) for their options.

## `@block/text` and `@block/md`

For words. Use `@block/text` for a label, a heading, or a caption — sized and coloured with tokens, and split into emphasised spans when a caption carries numbers. Use `@block/md` when you want a block of prose with real Markdown: headings, lists, emphasis, GFM tables, and embedded live blocks via ` ```block ` fences (see [Notebooks](../notebooks.md)). Reach for `md` to narrate a dashboard or write a runbook alongside the data.

```json
{ "@block/text": { "text": "Title", "size": "xl", "color": "muted" } }
```

When `text` resolves to a number, add a `format` to render it as bytes, a duration, a percent, and so on — the same formats used by `@block/stat` and `@block/table` columns. String values pass through unchanged.

```json
{ "@block/text": { "text": { "@expr/get_context": "bytes_used" }, "format": "bytes" } }
```

Add a `description` to show an info icon after the text, with the description in its tooltip, as a panel's `description` does. The info icon stays visible when the text is cut off.

```json
{ "@block/text": { "text": "p95", "description": "95th percentile of run duration in the range" } }
```

For a caption whose numbers should stand out from the words around them, give `text` an array of spans. Each span is a string, a number, an expression, or an object with its own `weight` (`normal`, `medium`, `semibold`, `bold`), `color`, and `format`; the block's `color`, `weight`, and `format` apply to every span that sets none of its own. Spans render inline, in order, on one line of flowing text.

```json
{
  "@block/text": {
    "size": "sm",
    "color": "muted",
    "text": [
      {
        "text": { "@expr/get_context": "cpu_cost_usd" },
        "format": { "currency": "USD" },
        "weight": "bold",
        "color": "default"
      },
      " / day of ClickHouse CPU · ",
      {
        "text": { "@expr/get_context": "query_share" },
        "format": "percent",
        "weight": "bold",
        "color": "warning"
      },
      " of all queries"
    ]
  }
}
```

A span's text is rendered as text, so a value containing `<strong>` or `**bold**` shows those characters. Emphasis comes from the span's own `weight` and `color`.

`@block/text` places its words in a [`@block/box`](layout-and-containers.md). It takes every box prop: `width`, `height`, `max_width`, `max_height`, `padding`, `background_color`, `border`, and `overflow`. Its width and height default to content sizing.

A text wraps at its container's width, including paths, refs, and JSON strings with no spaces. In a row, set `width: "fill"` to give the text the space left by the other blocks. This lets a badge keep its full title beside a long message:

```json
{
  "@block/row": [
    { "@block/badge": { "title": "succeeded", "color": "success" } },
    { "@block/text": { "text": { "@expr/get_context": "message" }, "width": "fill" } }
  ]
}
```

`width` also accepts `"auto"` or a fixed column count, such as `"40c"`.

`white_space` and `text_overflow` take the CSS `white-space` and `text-overflow` values. `white_space` defaults to the inherited value, which wraps. With `nowrap` or `pre`, a line that doesn't fit is cut off and ends as `text_overflow` says, which defaults to `ellipsis`.

```json
{
  "@block/text": {
    "text": { "@expr/get_context": "path" },
    "white_space": "nowrap",
    "max_width": "60c"
  }
}
```

`icon` shows an icon beside the text. It takes an icon name, an expression, or an object with `icon_type`, `size`, `color`, and `position` (`before`, the default, or `after`). The icon takes the text's size and color unless it sets its own.

```json
{
  "@block/text": {
    "text": "Open in editor",
    "icon": { "icon_type": "square-pen", "position": "after", "color": "muted" }
  }
}
```

The title of a panel, visualization, drawer, accordion item, banner, stat, and kv section takes the same input as `@block/text`, so a title can be a string or an object such as `{ "text": "Services", "icon": "server" }`.

`@block/md` takes a bare Markdown string, or an object when you want to set its `size` — the base text size, on the same token scale as `@block/text`. Headings, inline code, code blocks, and paragraph leading are all relative to it, so one `size` moves the whole document together. It defaults to `md`, the reading size; drop to `sm` for prose that sits beside dense UI and shouldn't compete with it.

```json
{ "@block/md": { "text": "Rolled back at **09:20**.", "size": "sm" } }
```

Use `file` in place of `text` to render a workspace `.md` file. Relative paths resolve against the file that contains the block. Markdown cells resolve relative references against the Markdown file, and the block loads the template files those cells reference. Changes to the file update the rendered block. A failed read is retried after a workspace file change. Validation reports a `missing_ref_target` issue when the selected workspace scope includes the literal `file` path and the current tree does not contain it.

```json
{ "@block/md": { "file": "./runbook.md" } }
```

A link with the `frame:` scheme links to a frame route and keeps the current time range. Each `{Name}` placeholder in the route takes the context value `Name`, such as a route param of the page or of an enclosing `@block/frame`. A link with a placeholder that has no value renders as its label. Validation reports a `frame:` link in literal Markdown text or a Markdown workflow guide whose route does not exist.

`extend` supplies context bindings for the Markdown's `frame:` links and cells, as `@block/context` does for its children. `text` and `size` read the surrounding context. This example links to a ClickHouse table using the alert's `Database` and `Table` group values:

```json
{
  "@block/md": {
    "text": "Open [the table](frame:@clickhouse/tables/{Database}/{Table}) to see its parts.",
    "extend": {
      "database_row": {
        "@expr/use_lazy": {
          "ref": "@frames/@core/detections.templates.json#/expr/detection_group",
          "params": { "name": "Database" }
        }
      },
      "Database": { "@expr/get": "database_row.Value" },
      "table_row": {
        "@expr/use_lazy": {
          "ref": "@frames/@core/detections.templates.json#/expr/detection_group",
          "params": { "name": "Table" }
        }
      },
      "Table": { "@expr/get": "table_row.Value" }
    }
  }
}
```

Workflow guides accept the same bindings in `{ "text": "…", "extend": { … } }` (see [workflow guides](../../reference/frame-schema.md)). Validation reports a guide link placeholder unless it is an `extend` key, `workflow_ref`, or `instance_key`. String guide placeholders are not checked because they can read route params from the frame that renders the guide.

```markdown
Check memory on the [Memory tab](frame:@opentelemetry/hosts/{HostName}/memory), or compare [all hosts](frame:@opentelemetry/hosts).
```

For literal Markdown in a file, `block` cells resolve relative refs against that file. A local ref such as `#/block/name` names a template in the same file. The page loads files named by `@block/use` refs in its document. [`@block/from_block_json`](composition-and-reuse.md#blockfrom_block_json) renders workflow guide cells, whose relative refs resolve against the file that defines the workflow. The guide carries its private helpers and eagerly referenced shared libraries. Use [`@block/use_lazy`](composition-and-reuse.md#blockuse_lazy) or `@expr/use_lazy` for additional shared libraries.

Validation reports `block` cells in literal Markdown text, including workflow guides, when the cell contains invalid JSON, fails the block schema, or links to or embeds a missing route. It also reports a `frame` cell attribute that names a missing route.

Literal text and `file` render ` ```block ` and ` ```sql ` fences as cells. Markdown returned by an expression renders them as code blocks, because that text can hold telemetry, such as tool output, log bodies, or span attributes.

In a read-only document, a cell without a `title`, `frame`, `from`, or `to` fence attribute renders only its output between the paragraphs. A cell with any of those attributes renders as a notebook cell, showing the title or query context. Every cell in an editable notebook renders as a notebook cell with its source editor and controls.

## `@block/code`

A syntax-highlighted code block — show a query, a config snippet, an example payload. Give it the source and a `language`.

`wrap` wraps long lines. Continuation lines start two characters after the source line's leading whitespace. `line_numbers` numbers each line, `max_lines` caps the visible lines before the block scrolls, and `copy` adds a button that copies the code. All four are off by default.

```json
{
  "@block/code": {
    "code": "select 1",
    "language": "sql",
    "wrap": true,
    "line_numbers": true,
    "max_lines": 12,
    "copy": true
  }
}
```

## `@block/icon` and `@block/badge`

Small status affordances. An `@block/icon` marks or decorates; a `@block/badge` is a coloured pill for a short status — `healthy`, `degraded`, `3 open`. Both take colour tokens, so drive the colour from data to turn them into at-a-glance signals.

`icon_type` accepts any [Lucide](https://lucide.dev) name or an OpenTelemetry `telemetry.sdk.language` value for a programming-language mark: `cpp`, `dotnet`, `erlang`, `go`, `java`, `nodejs`, `php`, `python`, `ruby`, `rust`, `swift`, `webjs`. These language values match the attribute values, so bind one directly from the column. About a hundred common Lucide icons, including every icon named by the shipped integration packs, load from a small bundle. The first use of any other Lucide name loads the full icon set, about 180 kB compressed.

```json
{ "@block/badge": { "title": "Healthy", "color": "success" } }
```

The `variant` prop picks the surface treatment. `default` (omitted) is a tinted fill, `outline` renders a bordered chip with no fill, `status` renders a colored indicator dot next to the title, and `level` renders no fill — just a 4px palette-colored bar down the left edge with the title in the palette's foreground color.

```json
{ "@block/badge": { "title": "Live", "color": "success", "variant": "status" } }
```

`icon` renders an icon before the title, in every variant. It takes the same names as `@block/icon`.

```json
{ "@block/badge": { "title": "3 firing", "color": "error", "icon": "bell-ring" } }
```

A badge in a narrow row, such as a panel's `aside` on a quarter-width card, truncates its title with an ellipsis instead of overflowing.

## `@block/banner`

Shows a notice before the data, such as a paused workflow, a collector that stopped reporting, or an empty workspace. The banner has one body block, authored inline or under `block`; use `@block/text` for a short message and `@block/md` for emphasis, links, or a list. An optional `title` appears above the body. It takes the input of `@block/text` and defaults to semibold `md` text. An optional `icon` appears before the title and body, centered on the title's line, or at the top of the body when there is no title.

```json
{
  "@block/banner": {
    "color": "warning",
    "icon": "triangle-alert",
    "@block/md": "Two workflows are **paused**. Resume them from the workflows page."
  }
}
```

`color` takes the badge palette and gives the banner the same surface as a [`@block/box`](layout-and-containers.md) with that `background_color` and `border: true`. `default` (omitted) renders the neutral `muted` surface, and `muted` adds muted text. The banner is a box with the `note` role, so its actions and any Markdown code take their colors from the banner's palette. `color`, `title`, and `icon` accept [expressions](../expressions/index.md).

`actions` accepts a block, an expression resolving to a block, or an object with `block` and `align`. Actions sit at the trailing edge beside the body by default. Set `align: "bottom"` to place them below the body. The `block` and `align` fields accept expressions.

```json
{
  "@block/banner": {
    "color": "info",
    "icon": "info",
    "actions": {
      "block": {
        "@block/button": {
          "title": "Connect",
          "variant": "primary",
          "click": { "@block/drawer": { "title": "Connect", "@block/text": "Form" } }
        }
      },
      "align": "bottom"
    },
    "@block/md": "No connector is configured. Connect a ClickHouse instance to start publishing frames."
  }
}
```

## `@block/tooltip`

Shows a plain-text `content` when the reader hovers or focuses its trigger, so an explanation takes no layout space. Wrap a child block to make it the trigger, such as a badge, a progress bar, or a line of text. The child sits beside `content` (`"@block/badge": …`) or under `block`.

```json
{
  "@block/tooltip": {
    "content": "Firing alerts and open recommendations from this pack's detection rules.",
    "@block/badge": { "title": "2 firing", "color": "warning", "variant": "status" }
  }
}
```

Without a child, an info icon is the trigger. `size` sets the icon to match a text size (default `md`):

```json
{ "@block/tooltip": { "content": "Share of disk space used on the fullest disk." } }
```

An empty `content` renders the child alone, or nothing when there is no child. A panel's `description` renders as this childless tooltip beside the title, with the icon sized to the title text; see [Panels](visualization.md#panels).

## `@block/link`

A `@block/text` that links somewhere. Use it to connect dashboards: a service name that jumps to that service's detail frame.

The target is one of the arms below. Put `text` and the link's other props inside that arm. A link takes the props of `@block/text`. The box props (`width`, `height`, `max_width`, `max_height`, `padding`, `background_color`, `border`, `overflow`) apply to the anchor, and the others apply to the text inside it.

`display` is `inline` (the default) or `button`. The `size` prop matches `@block/text` and `@block/button`, and defaults to `sm`; equal sizes use equal text sizes. An `inline` link is as tall as its text. A `button` link is as tall as a button of its size. Inline links have an underline at rest, except on panels with a background and border, where it appears on hover or active. A `button` link takes the `variant` of `@block/button`, defaulting to `secondary`; it also accepts `primary`. In a row with the default `align_items`, an `inline` link stretches to the height of the adjacent controls and centers its text.

An `inline` link ends with a chevron, or an external-link icon for an external URL. Set `"icon": false` to hide that icon, or set `icon` as on `@block/text` to replace it:

**`route`** — another frame, by its route plus the params filling any `{Name}` segments. Extra params become query params.

```json
{
  "@block/link": {
    "route": {
      "route": "services/{ServiceName}",
      "params": { "ServiceName": "checkout" },
      "text": "checkout"
    }
  }
}
```

The `route` can be an expression. Its segments other than `{Name}` segments are read as encoded frame id text, so a row link can put an encoded frame id from a column in front of a route. Here `HomeFrame` holds an encoded frame id, or `''` for the root frame:

```json
{
  "row_trigger": {
    "link": {
      "route": {
        "route": {
          "@expr/handlebars": "{{#if HomeFrame}}{{HomeFrame}}/{{/if}}+/detections/{Workflow}"
        },
        "params": { "Workflow": { "@expr/get_context": "WorkflowId" } }
      }
    }
  }
}
```

A literal `route` that starts with `./` or `../` names a frame [relative to the file](../../reference/frame-schema.md#relative-frame-ids) where it appears. Frame validation checks literal routes. Rendering checks expression routes; a `{Name}` segment without a param key is a block error. If a route resolves to an empty value, the block renders its text without a link.

**`to`** — a URL, in-app or external, with optional `query` params. The URL is expressible, so a table row can point at a per-row address.

```json
{
  "@block/link": {
    "to": { "url": "https://example.com/docs", "text": "Read the docs" }
  }
}
```

**`frame_id`** — a link to a concrete, encoded frame ID. Use an expression when a query or context value supplies the ID. `query` adds query params. If the ID resolves empty, the block renders its text without a link.

```json
{
  "@block/link": {
    "frame_id": { "frame_id": "services/checkout", "text": "checkout" }
  }
}
```

**`file`** — a workspace file that the link opens in the file editor at its start. A literal `path` that starts with `@` is a workspace path. Any other literal path resolves against the directory of the file that declares the link. An expression must resolve to a workspace path. The editor opens a [managed pack file](../../workspace/ownership-and-git.md#overrides-overlays) read-only.

```json
{
  "@block/link": {
    "file": { "path": "./checkout.workflows.json", "text": "Edit the workflows" }
  }
}
```

**`ref`** — an entry in a `*.workflows.json`, `*.resources.json`, or `*.connectors.json` file, named `<path>#<name>`. The link opens the file in the editor at that entry. The path follows the `file` arm's resolution rules. If the file's `.overrides.json` overlay defines the entry, the editor opens the overlay at that entry. Otherwise, the editor opens the base file. If neither file defines the entry, the base file opens at its start. A value without a path and an entry name produces a block error.

```json
{
  "@block/link": {
    "ref": { "ref": "./checkout.workflows.json#error_rate", "text": "error_rate" }
  }
}
```

A `file` or `ref` link renders with a file icon and links to `/workspace` with the file in the query. A plain click opens the file in the editor panel beside the current page. Modified and middle clicks open a new tab at the home page with the file open in the editor. When the file does not exist in the workspace, an error toast names the path.

The `frame_id`, `to`, `file`, and `ref` arms also accept the target as a bare string. The link text defaults to that string, as in `{ "@block/link": { "to": "https://example.com" } }`. The `route` arm has no shorthand because its route may contain `{Name}` segments that would render as literal braces.

Only the `route` and `frame_id` arms name a frame, so only they can be _current_: the link compares its resolved frame id against the frame being rendered, and marks the anchor `aria-current="page"` when they are the same. That reads the frame runtime rather than the address bar, so it holds in a notebook or a story too.
