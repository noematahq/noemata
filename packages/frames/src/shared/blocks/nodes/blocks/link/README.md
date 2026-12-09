# `@block/link`

A `@block/text` that links to a frame by route or frame ID, to a URL, or to a
workspace file. Each target arm contains `text`, may set the other props of
`@block/text`, and may set `display` (`inline` or `button`). The box props apply
to the anchor and the other text props to the `@block/text` child.

`size` means the same as on `@block/text` and `@block/button`, and defaults to
`sm`. An `inline` link is as tall as its text, and its underline runs along the
bottom edge. In a row with the default `align_items`, the link stretches to the
height of the controls beside it, with its text centered. A `button` link has the
height of a button of its size. An `inline` link ends with a chevron, or an
external-link icon for an external URL. `icon: false` hides that icon, and any
other `icon` replaces it.

## `route`

Another frame, by its route plus the params filling any `{Name}`
segments. Params that fill no segment become query params.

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

Segments other than `{Name}` segments are read as encoded frame ID text:
each is decoded, and the whole route is encoded once. `route` accepts an
expression, which lets a row link put an encoded frame ID from a column in
front of a route:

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

Offline link validation checks a literal `route`: its `{Name}` segments against
`params`, and the route itself. An expression `route` has its segments checked
when it renders. A route that resolves empty renders the text without a link.

There is no string shorthand for `route` targets because a route with
`{Name}` segments is not useful as link text.

## `frame_id`

Links to an encoded frame ID. `frame_id` accepts an expression; `query`
adds query params. If the ID resolves empty, the block renders its text without a link.

```json
{
  "@block/link": {
    "frame_id": { "frame_id": "services/checkout", "text": "checkout" }
  }
}
```

```json
{
  "@block/link": {
    "frame_id": {
      "frame_id": { "@expr/get_context": "AlertRoute" },
      "query": { "event": { "@expr/get_context": "EventId" } },
      "text": "Open"
    }
  }
}
```

The arm also takes the id on its own, and the link's text defaults to it:

```json
{ "@block/link": { "frame_id": "services/checkout" } }
```

## `to`

A URL, in-app or external, with optional `query` params. The URL is expressible,
so a table row can point at a per-row address.

```json
{
  "@block/link": {
    "to": { "url": "https://example.com/docs", "text": "Read the docs" }
  }
}
```

Same shorthand — the URL on its own, which also becomes the text. It stays
expressible, so both the target and the label resolve per row:

```json
{ "@block/link": { "to": "https://example.com/docs" } }
```

## `file`

A workspace file that the link opens in the file editor at its start. A literal
`path` that does not start with `@` resolves against the directory of the
declaring file when the document is parsed. An expression must resolve to a
workspace path.

```json
{ "@block/link": { "file": "./checkout.workflows.json" } }
```

## `ref`

An entry in a workflows, resources, or connectors file, named `<path>#<name>`.
The link opens the file in the editor at that entry. If the file's
`.overrides.json` overlay defines the entry, the editor opens the overlay;
otherwise, it opens the base file. If neither file defines the entry, the base
file opens at its start. A value without a path and an entry name raises
`LinkRefError`.

```json
{ "@block/link": { "ref": "./checkout.workflows.json#error_rate" } }
```

`file` and `ref` targets link to the Files page with the file selected. The
file editor opens a plain click on such a link in place. A modified or middle
click opens the Files page in a new tab, where the file opens in the editor.
When the file does not exist in the workspace, an error toast names the path.

## Current route

Frame links are current when their concrete target matches the frame being
rendered. URL and file targets are never current.

The match is exact. A link to an ancestor frame is not current.

## Resolution

An empty URL or an empty placeholder value renders the child without a link. A
missing parameter key for a `{Name}` placeholder raises `FrameLinkParamError`
during offline validation.

## Row links

The `link` arm of a row trigger uses `RowLinkTarget` across `@block/table`'s
`row_trigger`, `@block/waffle`'s `cell_trigger`, and `@block/timeline`'s
`event_trigger` and `labels.trigger`. Each arm carries a per-row `label`, no
`display` or `size`, and no child. All arms there take the bare string
shorthand, `route` included, since a row link's text comes from `label` rather
than from the target. `rowLinkNodes` desugars them into one `@block/link` per
row.
