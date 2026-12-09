---
title: 'Composition & reuse'
description: 'Blocks for embedding frames, reusing templates, and providing context to child blocks.'
---

Use these blocks to embed another frame, reuse a block template, or provide context to descendant blocks. See [Pages & templates](../templates.md) for how they compose into a page.

## `@block/page`

The root of a route's page — a padded container with an optional title, and the place to set the page's default time range. It's typically the outermost block, with everything else nested inside it.

```json
{ "@block/page": { "title": "Dashboard", "padding": "lg", "block": { "@block/text": "Body" } } }
```

## `@block/frame`

Renders its child using another frame's view. `route` names the frame by its route, whose `{Param}` segments are filled from `params`.

```json
{
  "@block/frame": {
    "route": "services/{ServiceName}",
    "params": { "ServiceName": "checkout" },
    "block": {
      "@block/stat": { "title": "Spans", "value": { "@expr/query": "SELECT count() FROM spans" } }
    }
  }
}
```

`params` values are plain, decoded strings — a value containing a `/` or a space is escaped for you when the frame id is built, so an operation named `GET /api/products` still addresses one path segment.

When you already hold the frame id — the URL path of the frame, with its segments filled and percent-encoded — reference it as `frame_id` instead. It is used verbatim, so a segment that already carries a `%2F` is not escaped a second time:

```json
{
  "@block/frame": {
    "frame_id": "services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder",
    "block": { "@block/text": "Rendered against that operation's view" }
  }
}
```

Use `route` + `params` to author a block by hand. Use `frame_id` when you have the frame ID from the address bar, an agent chat attachment, or a notebook's `frame` fence. The two forms are mutually exclusive. `frame_id` also accepts an expression, such as `{ "@expr/get": "subject" }`, for a page that reads the ID from data; validation checks literal IDs only.

An embed is a **filter boundary**: it inherits the surrounding timerange, but not the surrounding filters. A filter names the tables it applies to, and those are the host view's — the embedded frame's view need not define them at all. Filter the embed from controls inside it.

## `@block/outlet`

Renders the page [section](../../reference/frame-schema.md#sections) selected by the current route. It takes no props.

```json
{ "@block/outlet": {} }
```

The page content around the outlet remains visible when the route changes sections. The outlet renders nothing when no section is selected, including when the page URL has no `routes.default` or the page is rendered outside a route.

## `@block/use`

Renders a named [block template](../templates.md) with parameters. Use it to reuse a block structure, such as a service row or metric tile.

```json
{ "@block/use": { "ref": "#/block/service_row", "params": { "service_name": "checkout" } } }
```

Add an `id` to name the instance. A shared template can't declare one itself — an `id` is view-unique, and a template used twice would declare it twice — so the use site names it, per call:

```json
{
  "@block/use": {
    "ref": "#/block/service_row",
    "params": { "service_name": "checkout" },
    "id": "checkout_row"
  }
}
```

## `@block/use_lazy`

Takes the same input as `@block/use` and loads the referenced template file when the block renders. A page loads template files named by refs in its document. Use `@block/use_lazy`, or `@expr/use_lazy` for an expression template, when a ref comes from dynamically generated data whose template libraries have not been loaded.

```json
{ "@block/use_lazy": "@frames/services/cards.templates.json#/block/label" }
```

- The block suspends while the file loads, and reloads it when the file, or a template file it references, changes.
- A workflow cannot use `@block/use_lazy` or `@expr/use_lazy`. Validation reports `workflow_lazy_template` for one in a workflow definition, and a lazy use rendered in a workflow run fails.
- A shared page cannot load a template file from a local directory.

## `@block/from_block_json`

Renders a block or list of blocks from an expression. The expression may return the blocks directly or as JSON text. A missing value, `null`, or an empty list renders nothing; any other value fails with `InvalidBlockJSONError`.

```json
{ "@block/from_block_json": { "@expr/get": "workflow.GuideBlock" } }
```

To show an empty state instead of nothing, use the `{ value, empty }` form. `empty` takes a message or a block, as the `empty` prop of a visualization block does.

```json
{
  "@block/from_block_json": {
    "value": { "@expr/get": "workflow.GuideBlock" },
    "empty": "No guide for this workflow."
  }
}
```

**`@block/from_block_json` runs untrusted content.** The resolved blocks run with the viewer's database access. Their SQL text reaches the database as written, and they can read and write state or load templates. Use values from workspace files, such as the `GuideBlock` column of [`@expr/from_workflows`](../expressions/queries.md#workspace-catalogs). Do not pass URL state, control values, telemetry, or query results that may contain data written outside the workspace.

- Relative refs and file paths in returned blocks are not resolved against a file. Write them as workspace paths, such as `@frames/services/cards.templates.json#/block/label`. Workflow guide refs are resolved against the workflow file before the guide enters `GuideBlock`.
- Load templates with `@block/use_lazy`, because the page has not loaded the files the blocks reference.

Workflow guides use `@block/from_block_json` too. `@expr/from_workflows` provides `GuideBlock` with the workflow’s private template scope and loaded shared libraries. It renders `@block/md` at size `sm` for Markdown guides, with the guide's `extend` for `{ text, extend }` guides, or `@block/use_lazy` for `{ use }` guides. A workflow without a guide has a `null` `GuideBlock`. The core `guide` template shows "No guide for this workflow." when the workflow or its guide is missing:

```json
{
  "@block/context": {
    "extend": {
      "guide_workflow": { "@expr/from_workflows": { "where": "Ref = {workflow_ref:String}" } }
    },
    "@block/from_block_json": {
      "value": { "@expr/get": "guide_workflow.GuideBlock" },
      "empty": "No guide for this workflow."
    }
  }
}
```

The guide can read the page’s context values. Its template references resolve in the workflows file: private helpers and eagerly referenced shared libraries accompany the guide. Use `@expr/use_lazy` for other shared libraries. See the `+/detections` README in the `core` integration for the guide context available on those pages.

## `@block/context`

Makes context values available to its child blocks. Use `extend` to define values shared by controls and queries. Set `timerange` or `filters` to scope those values to a subtree. Set `frame` to use another frame's view.

```json
{
  "@block/context": {
    "extend": { "greeting": { "@expr/literal": "hello" } },
    "block": { "@block/text": { "text": { "@expr/get_context": "greeting" } } }
  }
}
```

The keys in `extend` resolve against the scope the same block opens, so a query there runs over the window that block's `timerange` sets and against the frame its `frame` resolves — put them on one block rather than nesting a second `@block/context`.

```json
{
  "@block/context": {
    "timerange": { "from": { "value": -7, "unit": "days" } },
    "extend": { "rows": { "@expr/query": "SELECT count() FROM traces" } },
    "block": { "@block/text": { "text": { "@expr/handlebars": "{{rows}}" } } }
  }
}
```

`filters` registers predicates in the child blocks' filter scope. A [`@block/filter_bar`](inputs-and-controls.md) inside the scope lists the predicates and lets the reader edit or remove them. When `frame` is set, the scope contains only the listed predicates. Otherwise, the scope also includes predicates from the surrounding scope.

Each entry is one of:

- A SQL predicate over the view's columns and scalars: `"StatusCode = 'Error'"`, or `{ "sql": "Duration > {min:UInt64}", "parameters": { "min": 100 } }`.
- `{ "expression": <SQL predicate>, "label": …, "tables": […] }` sets the filter bar label and limits the predicate to the listed view tables.
- `{ "field": { "column": …, "value": …, "operator": "eq" | "neq", "type": …, "tables": […] } }` compares a view column or scalar with a value. `operator` defaults to `eq`; `type` defaults to `string`.

```json
{
  "@block/context": {
    "frame": "services",
    "filters": [
      "StatusCode = 'Error'",
      { "field": { "column": "ServiceName", "value": "checkout" } }
    ],
    "extend": { "rows": { "@expr/query": "SELECT count() FROM traces" } },
    "block": { "@block/text": { "text": { "@expr/handlebars": "{{rows}}" } } }
  }
}
```

## `@block/filter_context`

Creates a scope for filter controls and queries. Controls such as [`@block/filter_bar`](inputs-and-controls.md), [`@block/search`](inputs-and-controls.md), and [`@block/field_filter`](inputs-and-controls.md) write filters to the scope. Queries inside it read those filters.

The scope only bounds where filters are read and written; it doesn't change which tables a filter applies to — that travels with the filter itself. `@block/field_filter` and `@block/facet` derive it from the view tables that actually define the field, so on a view combining tables with different columns the predicate only reaches the ones that can resolve it. Set `table` on the individual control to narrow it further.

```json
{ "@block/filter_context": { "block": { "@block/text": "scoped" } } }
```
