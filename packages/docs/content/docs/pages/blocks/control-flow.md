---
title: 'Control flow'
description: 'Blocks that shape the tree itself — repeat per row, branch on a value, defer until scrolled to, or redirect.'
---

Most blocks are static structure. These let the block tree depend on data — repeat a block per row, or pick a block by value — so a page can adapt to what the query returns, or hold part of it back until the reader gets there.

## `@block/foreach`

Repeats a child block once per row of `from` and renders the copies in the selected container. Use it to show a card for each service or a row for each alert. The child can read `row` and `index` with `@expr/get` or an `@expr/handlebars` template. Set `as` to rename either output; a string names only the row, while a map such as `{ "row": "service", "index": "i" }` can rename both. Pair `@block/foreach` with [`@block/pagination`](inputs-and-controls.md) for long lists.

The variant key names the container:

| Variant    | Renders                                                                            |
| ---------- | ---------------------------------------------------------------------------------- |
| `column`   | A `@block/column` with one item per row; accepts column props such as `gap`        |
| `row`      | A `@block/row` with one item per row; accepts row props                            |
| `stack`    | A `@block/stack` with one item per row; accepts stack props, including `direction` |
| `grid`     | A `@block/grid` with one cell per row; accepts grid props and an `item` block      |
| `fragment` | The items without a container                                                      |

`from` accepts table data, an expression, a tagged query such as `{ "query": … }`, or the name of a view table or context table, as in `@block/table`. Expressions and inline data are compiled as written, so an array binds each element as a row. A table name or query binds the table's records.

```json
{
  "@block/foreach": {
    "column": {
      "from": { "@expr/get_context": "services" },
      "as": { "row": "service", "index": "i" },
      "gap": "sm",
      "@block/text": { "text": { "@expr/handlebars": "{{i}}: {{service.ServiceName}}" } }
    }
  }
}
```

In the `grid` variant, `item` holds the block to repeat. Set `cols` and `rows` on `item` to control each cell's column and row spans:

```json
{
  "@block/foreach": {
    "grid": {
      "from": { "query": { "from": "spans", "select": "ServiceName", "group_by": "ServiceName" } },
      "as": "service",
      "cols": 3,
      "item": {
        "rows": 1,
        "@block/stat": { "title": { "@expr/get": "service.ServiceName" }, "value": "…" }
      }
    }
  }
}
```

Each item keeps its block state while its row index remains. When rows change, an existing index reads the new row, a new index creates an item, and a removed index disposes its item.

In the `fragment` variant, set `key` to a row field whose string value identifies each item instead of its row index. Use `key` when rows can be filtered or reordered and an item holds state, such as an expanded `@block/accordion` section. Every row must have a value in the field, and those values must be distinct after conversion to strings.

```json
{
  "@block/foreach": {
    "fragment": {
      "from": { "@expr/get": "tables" },
      "as": "section",
      "key": "Table",
      "@block/accordion": {
        "items": [{ "title": { "@expr/get": "section.Table" }, "@block/text": "…" }]
      }
    }
  }
}
```

## `@block/case`

Renders the one case that matches a context value — the block-level equivalent of a `switch` statement. Use it to swap a whole view by state: a status badge per health level, a different chart per selected mode. The top-level key is the context value to match on; `default` is the fallback.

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

The input is a `lookup` or `when` case, as in [`@expr/case`](../expressions/combinators-and-templates.md#exprcase), with blocks as results. Use `null` to render a block when the value is `null` or missing. Use `{ "is": { "empty": {} } }` in a `when` branch when a query result has no rows or a list has no items.

To let the reader pick which case shows, pair it with a [`@block/switch`](inputs-and-controls.md) segmented control that writes the same context key.

## `@block/lazy`

Holds its child back until the reader scrolls it into view. Nothing inside is reduced before that — no expression compiles, no query runs — so a long page only pays for the part someone actually looks at. Reach for it on pages that stack many independent queries down a scroll: a notebook, a long report, a hub with a dozen panels below the fold.

The child goes inline (or under `block`, like any other single-child block). `placeholder` is what stands in until it mounts.

```json
{
  "@block/lazy": {
    "placeholder": { "@block/text": "Scroll to load" },
    "@block/table": { "from": { "query": "SELECT service, p95 FROM latency" } }
  }
}
```

Once mounted the child stays mounted — scrolling back past it doesn't tear down its state or re-run its queries.

An omitted `placeholder` leaves the slot empty, which collapses to zero height. Several empty lazy blocks in a row therefore all sit inside the first screenful and mount together, which defeats the point — give each one a placeholder roughly the size of its child.

Deferring needs a viewport to report the child on screen. A render with none — `noemata run`, `noemata test` — mounts every lazy child up front instead, so validation and screenshots see the whole page rather than a stack of placeholders.

## `@block/redirect`

Navigates to `target` when it renders and renders nothing. The target accepts the same fields as [`@block/link`](content-and-media.md#blocklink), except `text`: `route`, `frame_id`, `to`, `file`, or `ref`. The redirect replaces the current history entry, so **Back** skips the page that redirected. An empty target does nothing. A render without a browser, such as `noemata run`, does not navigate.

`notify` displays a notification after navigation. Use `{ "success": { "message": … } }` or `{ "error": { "message": … } }`; `message` can be an expression.

Render a redirect from a branch that is taken once, such as the `success` block of a form submit step:

```json
{
  "@block/redirect": {
    "target": { "frame_id": "+/manage/connectors" },
    "notify": {
      "success": { "message": { "@expr/handlebars": "Created the connector {{values.name}}." } }
    }
  }
}
```
