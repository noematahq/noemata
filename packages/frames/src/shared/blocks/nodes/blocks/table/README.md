# `@block/table`

Tabular block that renders an Arrow-backed `DataTable` as a header +
body grid. Columns are progressively typed: a column can be a plain
value reference, a Handlebars template, or an arbitrary child block
rendered per row. `row_trigger` optionally makes each row an activator for
a `Triggerable` (today: a drawer) that opens against that row's data
(`click`), a navigation link to a per-row target (`link`), or both
(`peek`).

## Usage

```ts
// Inline data + explicit columns
{
  '@block/table': {
    columns: [
      { title: 'Name', value: 'name' },
      { title: 'Age', value: 'age' },
    ],
    from: {
      '@expr/data_table': [
        { name: 'Alice', age: 30 },
        { name: 'Bob', age: 25 },
      ],
    },
  },
}

// Range query against the surrounding TimerangeContext
{
  '@block/table': {
    columns: ['Duration'],
    from: { '@expr/query': 'SELECT * FROM traces' },
  },
}

// Columns inferred from the resolved DataTable
{
  '@block/table': {
    from: { '@expr/query': 'SELECT _ts, ServiceName FROM logs' },
  },
}

// Row click opens a drawer scoped to the clicked row
{
  '@block/table': {
    columns: [
      { title: 'Service', value: 'service' },
      { title: 'Region', value: 'region' },
    ],
    from: { '@expr/query': 'SELECT service, region, owner FROM services' },
    row_trigger: {
      click: {
        '@block/drawer': {
          title: { '@expr/handlebars': '{{service}} ({{region}})' },
          '@block/text': { text: { '@expr/handlebars': 'Owner: {{owner}}' } },
        },
      },
    },
  },
}

// Each row is a real link to that row's frame
{
  '@block/table': {
    columns: [{ title: 'Service', value: 'ServiceName' }],
    from: { '@expr/query': 'SELECT ServiceName FROM services' },
    link: {
      to: {
        id: 'services/{ServiceName}',
        params: { ServiceName: { '@expr/get_context': 'ServiceName' } },
      },
      label: { '@expr/handlebars': 'View {{ServiceName}}' },
    },
  },
}
```

## Props

| Prop                | Type                                                               | Description                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`              | `ExprQuery \| ExprRangeQuery \| ExprUnboundQuery \| ExprDataTable` | Required. Must evaluate to a `DataTable`.                                                                                                               |
| `columns`           | `CellColumn[]`                                                     | Optional. When omitted, derived from the table.                                                                                                         |
| `row_trigger`       | `{ click } \| { link } \| { peek: { click, link } }`, expressible  | Optional. What activating a row does. See [Row trigger](#row-trigger).                                                                                  |
| `compact`           | `boolean`                                                          | Optional. Denser layout. Defaults to `false` (`comfortable`); `true` maps to `condensed`.                                                               |
| `overflow`          | `{ pagination: {...} } \| { scroll: {} }`                          | Optional. Strategy for large result sets. Defaults to `pagination: {}` — there is no un-paginated, un-scrollable mode. See [Overflow](#overflow-modes). |
| `sort`              | `{ column?, direction?, enabled? }`                                | Optional. Interactive single-column sort, applied at the data layer. Omit to leave headers inert. See [Sorting](#sorting).                              |
| `displayed_columns` | `Expressible<string[]>`                                            | Optional. Which columns show, in which order, by key. Bindable. See [Displayed columns](#displayed-columns).                                            |

## Column types

Columns use the `CellColumn` vocabulary shared with `@block/kv`
(`cell_column.ts`), instantiated as `TableColumn` — one of four
progressive forms:

| Form                 | Shape                                        | Renders                                      |
| -------------------- | -------------------------------------------- | -------------------------------------------- |
| String shorthand     | `'colName'`                                  | Value column displaying that column          |
| `CellColumnValue`    | `{ title?, value, column?, id?, format? }`   | Cell value as `@element/text` (formatted)    |
| `CellColumnTemplate` | `{ title?, template, column?, id? }`         | Handlebars template rendered against the row |
| `CellColumnBlock`    | `WithBlock<{ title?, column?, id? }, Block>` | Child block rendered per row, in row context |

`value` is a SQL value expression. If the result has a column with the same
name, the cell reads that column. Otherwise the table computes the expression
and adds it to the result under the column's `id`. A computed `subtitle` is
added under `<id>__subtitle`. The added columns are available for sorting
and filtering. Deferred columns are included in the result before expressions
are projected.

`id` is the column's key: the alias a computed `value` is projected
under, and the name column state refers to. It defaults to the `value`
text on a value column, then to `column`, then to a literal `title`,
then to the column's position. Two columns computing different SQL under
the same `id` is an error.

`title` defaults from the view scalar named by `column` or `value`. If that
scalar has no declared title, the table uses the result column name. Block
columns with `column` inherit the named column's title. A `title` may also be a
`@block/text`, which renders as the header; filter pills and the column
selector use its text.

`description` adds an info icon after the header text, with the description in
its tooltip. A `@block/text` title with its own `description` keeps that one.

`subtitle` on a value column is a second, muted line beneath the cell value.
It takes the same SQL shape as `value`.

`format` accepts the same shape as elsewhere in the platform (percent,
duration, rate, etc.) and is applied to numeric cell values via
`getFormatter`.

### `column` — the column behind a cell

Every column form accepts `column`, the result column used by sorting and
filter actions.

- For value columns, `column` defaults to the displayed output column. Set it
  when the displayed column is an alias of the view column used for filtering.
- For block and template columns, set `column` to enable sorting and filtering.
  It must name a column in the table result.

Filter actions can target a view column outside the table result when a value
column supplies its displayed value. Sorting uses a result column; other
headers remain inert when their target is absent.

## Cell filters

Cells in a filterable column carry a hover quick menu (filter to /
exclude this value, copy value). Which columns are filterable follows
from `column` and the value's type:

- **Auto**: a string-typed value column is filterable on its own value.
- **Explicit `column`**: opts any column in, as long as the value's type
  has a safe equality binding (temporal/decimal/composite types are
  skipped).

The predicate routes **frame-wide** (into the surrounding
`FilterContext`, affecting every panel) when the target is a view filter
column; otherwise it applies **table-local** — a `WHERE` on the table's
own output, shown as a removable chip above the body. Table-local is the
right scope for a grouped table's aggregate aliases, which can't fold
into the frame's query.

## Row context

`CellColumnTemplate`, `CellColumnBlock`, and expression-valued `color` and
`background_color` evaluate inside a per-row binding scope (`useRowScopes`,
keyed by row index):

- Templates (`{{name}}`) resolve against the row's columns first, then
  fall back to the surrounding context. Row bindings always shadow
  context bindings of the same name.
- Block columns are wrapped in `@block/context` whose `extend` map binds
  the row's columns with `@expr/raw`, so the child block can reach them
  with `@expr/get_context` or any other binding-aware expression.
- Each template, tone expression, and block compiles once per row index. A
  refreshed result with the same columns reaches them as new binding values;
  only added or removed rows create or dispose per-row instances.

## Row trigger

`row_trigger` takes one arm:

- `{ click }` opens a triggerable in row scope. See
  [Row click → triggerable](#row-click--triggerable).
- `{ link }` makes the row a real anchor. See [Row links](#row-links).
- `{ peek: { click, link } }` does both. See [Peek](#peek).

The slot accepts an expression that chooses one arm once for the block, using
the block's context. The expression cannot read row fields, so a template can
choose an arm from a parameter with `@expr/case`. The chosen arm's target and
triggerable are evaluated for each row. Relative frame ids in a literal arm
are resolved against the authoring file; expression-chosen arms must use full
frame ids.

## Row click → triggerable

The `click` arm accepts a `Triggerable`, currently `@block/drawer`. The table
opens it with the activated row's data in scope.

- The row snapshot is taken at click time, so a later refresh of
  `from` does NOT swap the open drawer's body to a different row —
  the user keeps seeing the row they clicked until they close.
- Removing the `click` arm on re-render closes any open drawer.
- The currently-expanded row is highlighted and gets `aria-expanded`
  and `aria-haspopup="dialog"` for screen-reader / keyboard users.
- Clicks and Enter/Space activations whose target is an interactive
  descendant of a cell (link, button, checkbox, input, …) do NOT
  fire the row trigger — cell-level controls keep their own
  activation semantics.

## Row links

The `link` arm makes the whole row a navigable link.

The slot accepts the same targets as `@block/link`: `route` (`{ route, params? }`),
`frame_id` (`{ frame_id, query? }`), and `to` (`{ url, query? }`). Each target
also accepts a bare string for its ID or URL. Put a per-row `label` inside the
target arm:

```json
{
  "row_trigger": {
    "link": {
      "route": {
        "route": "services/{ServiceName}",
        "params": { "ServiceName": { "@expr/get_context": "ServiceName" } },
        "label": { "@expr/handlebars": "View {{ServiceName}}" }
      }
    }
  }
}
```

`label` is an optional accessible name for the row anchor. It defaults to the
target when omitted. The target parameters and `label` are evaluated for each
row with that row's fields in scope. Use an expression such as `@expr/case` or
`@expr/handlebars` for conditional targets.

The component renders each row with the anchor stretched to cover the
whole row (the "stretched link" pattern):

- Each row uses a real `<a href>`, so copy address, open in a new tab or
  window, middle-click, and keyboard focus and Enter work natively.
- `label` is the anchor's accessible name, but is not shown visually (the
  row's own cells are what the user sees).
- Genuinely interactive cell content (a cell-level `@block/link`, a
  button, an input) is raised above the overlay, so it keeps its own
  clicks. Plain cell text sits below the overlay, so clicking it
  activates the row link. As with any stretched link, text selection
  over plain cells is suppressed.
- With the `link` arm, `onRowClick`, `detail`, and `aria-haspopup` are
  absent.

## Peek

The `peek` arm makes each row a link and gives it a triggerable:

- A primary-button click or Enter without a modifier key opens the
  triggerable instead of following the link.
- A click or Enter with a modifier key, a middle click, and the context menu
  keep the anchor's native behaviour.
- The anchor is the row's only tab stop; the row itself takes no `tabIndex`.
- A row whose link target resolves empty renders no anchor. A click on it
  activates the triggerable, and it has no tab stop.
- The triggerable receives the row's fields. The link target does not add
  fields to the triggerable's context.

## Deferred columns

`defer` names independent Table-valued queries that left-join onto the
displayed rows by `on` once they land. The table renders its `from` rows
immediately — each entry's queries hold non-blocking zone tasks (settle
still waits, so headless renders capture the joined result) — and cells
whose value can only come from a pending entry render a shimmer
placeholder. An entry's `from` compiles with the table's pre-join
`visible` page bound in scope, so it may bound itself to the displayed
rows (`where: "Sid IN (SELECT Sid FROM visible)"`) or load the whole
window once and serve page flips from memory. An entry that reads `visible`
joins a result only after reading the displayed page. A page, sort, or filter
change therefore shows placeholders until the entry lands for the new rows.
Deferred columns are not sortable and take no table-local cell filter because
both compose into the `from` query, which cannot use deferred columns.

### Per-row sub-tables (spark cells)

To load a _set_ of rows per key in one query — a timeseries per row for a
sparkline or heat strip — wrap the entry's query in `@expr/nest`: it
groups by the join key and folds each group into a sub-table-valued
column, so the join stays one-row-per-key. The joined cell reaches each
block cell's row context as a typed sub-`Table` (an unmatched row gets a
zero-row table with the same columns), which a compact plot reads by
name with no per-row queries:

```jsonc
{
  "@block/table": {
    "columns": [
      { "title": "Session", "value": "Sid" },
      {
        "title": "Activity",
        "@block/plot": {
          "bar_y": {
            "compact": true,
            "chrome": false,
            "content_width": "40c",
            "from": "series",
            "y": "Events",
          },
        },
      },
    ],
    "from": { "@expr/query": "SELECT Sid FROM sessions" },
    "defer": {
      "activity": {
        "from": {
          "@expr/nest": [
            {
              "@expr/timeseries_query": {
                "from": "events",
                "select": ["Sid", "Events"],
                "group_by": "Sid",
              },
            },
            { "by": "Sid", "into": "series" },
          ],
        },
        "on": "Sid",
      },
    },
  },
}
```

Set the plot's `content_width` to a column count such as `"40c"` to size the
spark cell's chart. Comfortable rows are 48px tall; condensed rows are 32px
tall. The compact chart does not need an explicit height.
Omit `x` for a bucketed (timeseries) series: the domain channel defaults
to the aligned time column, riding the over-time rewrite to bucket-wide
rects on a utc scale whose domain pins to the ambient window — so every
row's spark shares the window's x-domain even though each sub-table holds
only its own buckets. A bare-string mark `from` is checked against view
tables before row context — pick a nested column name that doesn't shadow
one. A _multi-series_ spark still needs `@expr/densify` before
`@expr/nest`: the mark completes the bucket axis of the sub-table it
draws, but a series absent from a whole sub-table has no row there to
complete, and a stack needs every series at every bucket.

## Overflow modes

`overflow` selects how the table handles result sets that don't fit
inline. It's an external variant: exactly one of `pagination` or
`scroll` may be set. **When omitted, it defaults to `pagination: {}`**
— a bare `@block/table` is paginated. Use `scroll` to render every row
inside a vertically scrollable body. With `content_height: 'auto'`, the
body has no height cap and the surface around the table scrolls.

### `{ pagination: { ... } }`

Slices the result with `LIMIT/OFFSET` by wrapping `from` in an
`@expr/unbound_query` and renders an `@element/pagination` control as
`children.pagination`. A second wrap with
`select: { __total: 'count()' }` drives the total page count.

Where those two wraps run depends on how `from` composes:

- A `from` that composes into SQL — a table/CTE reference, a `{ sql }`
  fragment, or a tagged `{ query }` sub-query — pushes both wraps down,
  so paging costs two database round-trips against one for `scroll`. A
  _view-table_ reference composes as a tagged `{ query: { from } }`
  (`fromForQuerySlot`). That nested level re-applies the ambient timerange and
  filters, which the unbound wraps above it leave out.
- An `@expr/*` `from` is evaluated **once** to a `Table` and injected as an
  external table. Both wraps then slice, sort and count that materialised
  result, which the in-memory planner answers without a round-trip — so
  paging costs the same single execution as `scroll`. Choose between them
  on how many rows the user should see, not on query cost.

A row-level `background_color` is an `<expr> AS __row_bg` item in the
select of the wrap around `from`, next to the computed columns, so it runs
wherever the two pagination wraps run.

A table-local filter is a `WHERE` on both wraps, built from `q` nodes
(`table_local_filter.ts`). Over an `@expr/*` `from` the in-memory planner
evaluates it against the materialised `Table`, so filtering costs no
database work; over a composed `from` the database prunes on it. Either
way a new predicate resets the page to 0 — it is a different result set,
not a different view of the same one.

| Field      | Type         | Description                                                                                          |
| ---------- | ------------ | ---------------------------------------------------------------------------------------------------- |
| `pageSize` | `Expression` | Optional two-way binding for rows per page. Defaults to an in-memory `@expr/state` of 10.            |
| `page`     | `Expression` | Optional two-way binding for the zero-based page index. Defaults to an in-memory `@expr/state` of 0. |

`pageSize` / `page` are bindable: a writable value (an `@expr/state`,
`@expr/url_state`, or `@expr/local_state`) lets paging be shared with or
driven by the surrounding context, while a read-only value (a literal or
computed expression) pins the page and disables navigation. Omitting
either creates a private in-memory `@expr/state`.

```ts
{
  '@block/table': {
    from: { '@expr/query': 'SELECT * FROM traces' },
    // Persist page + page size in the URL.
    overflow: {
      pagination: {
        pageSize: { '@expr/url_state': 'pageSize' },
        page: { '@expr/url_state': 'page' },
      },
    },
  },
}
```

Behaviour:

- Page resets to 0 whenever `from`, `pageSize`, or the active `sort`
  changes.
- Initial load shows a loading state; on subsequent page changes the
  previously rendered slice is kept visible while the new one is in
  flight.
- The count query depends only on `from`, so paging and sorting do
  **not** re-fire it.
- Empty data yields `count: 0` (no pages).
- The pagination control's compactness follows the block-level
  `compact` flag.

Sources:

- **Query expressions** (`@expr/query`, `@expr/range_query`,
  `@expr/timeseries_query`, `@expr/unbound_query`) pass through
  unchanged into the wrapping `unbound_query`'s `from:` slot, nest
  as a SQL subquery, and inherit the surrounding `TimerangeContext`.
- **Non-query inputs** (raw `Table`, `@expr/data_table`,
  `@expr/literal`, `@expr/get_context`) flow through the inline-from
  external-table overlay (`extract_inline_from_expressions`), so
  ClickHouse runs `SELECT * FROM __inline_from LIMIT n OFFSET m`
  against the materialised Arrow table.

### `{ scroll: {} }`

Renders every row inside a vertically scrollable body, capped at a
fixed height unless `content_height` is `'auto'`. This mode issues no
LIMIT or count query. The element sets `scrollable: true` and adds
`boundedHeight: true` for a capped body. It also provides
`onScrollTop` / `onScrollBottom` listeners for the body's edges. The
listeners are no-ops today and will be wired to subject bindings when
`@expr/live_query` lands.

```ts
{
  '@block/table': {
    from: { '@expr/query': 'SELECT * FROM logs ORDER BY _ts DESC' },
    overflow: { scroll: {} },
  },
}
```

## Sorting

`sort` makes the column headers interactive: clicking an unsorted
column sorts it `ASC`, re-clicking the active column flips the
direction. The active column + direction are pushed down to the data
layer as an `order_by` clause on the `@expr/unbound_query` wrap (before
any pagination slicing) — there is no client-side sorting fallback.

| Field       | Type                 | Description                                                    |
| ----------- | -------------------- | -------------------------------------------------------------- |
| `column`    | `Expression`         | Optional two-way binding for the active column id.             |
| `direction` | `Expression`         | Optional two-way binding for the direction (`'ASC'`/`'DESC'`). |
| `enabled`   | `ExpressibleBoolean` | Optional. Whether sorting is on. Defaults to `true`.           |

`column` / `direction` are bindable (defaulting to in-memory
`@expr/state`), so the sort can be seeded, shared, or persisted (e.g.
via `@expr/url_state`). A read-only value pins the sort with inert
headers (the indicator still shows). Both start `undefined` — nothing is
sorted and no indicator shows — until the user clicks a header or the
binding is seeded.

Which header sorts by which column follows from `column` — see
[`column` — the column behind a cell](#column--the-column-behind-a-cell).
In short: value columns sort by their `column` when it is a column of
the table's result (their own `value` otherwise), and template/block
headers are sortable only with a `column` that resolves to a result
column.

Behaviour:

- With `overflow: { pagination: ... }`, the slice query carries the
  `ORDER BY`; the parallel count query does NOT (sort order has no
  effect on `count()`).
- With `overflow: { scroll: {} }`, the wrap adds just `order_by` —
  no LIMIT, no count.
- A sort change resets the current page to 0 (same as a `from`
  change).

```ts
// Seed an initial sort; users can still re-sort by clicking.
{
  '@block/table': {
    columns: [
      { title: 'Timestamp', value: 'ts' },
      { title: 'Duration', value: 'duration' },
    ],
    from: { '@expr/query': 'SELECT ts, duration FROM traces' },
    overflow: { pagination: { pageSize: { '@expr/state': 25 } } },
    sort: {
      column: { '@expr/state': 'ts' },
      direction: { '@expr/state': 'DESC' },
    },
  },
}
```

## Displayed columns

`displayed_columns` holds the keys of the columns to display, in display
order. A column's key is its `id` (see [Column types](#column-types) for
the defaults; a repeated key gets a `#n` suffix). Keys naming no column
are ignored, and a list that leaves nothing displayed falls back to the
authored columns, so a saved list survives a frame edit that renames or
removes a column.

The slot is bindable. Omitted, the block keeps a private `@expr/state`,
so every table has working controls whose state lasts for the page.
Bind `@expr/local_state` to persist a user's choice on their machine:

```jsonc
displayed_columns: {
  '@expr/local_state': {
    key: 'service_inventory_columns',
    schema: { type: 'array', items: { type: 'string' } },
  },
}
```

A read-only value (a literal list, a computed expression) pins the
columns and hands the element no controls. Hidden columns are still
projected and sortable at the data layer; only their rendering goes.

The element contract is `columns` (see [Element output](#element-output)):
the displayed columns per header, every column in authored order, and
`onChange`, which takes the next key list or `undefined` to restore the
authored columns. The
component offers a hover menu per header (hide, move left/right, choose
columns), header drag-and-drop to reorder, and the column selector: a
button that opens the columns menu (checkboxes in authored order plus a
reset) and shows the hidden count. The selector is its own element
(`@element/column_selector`); the reducer hands it to the enclosing
panel's header (`VizReduction.actions`) when the panel has one — a
`title`, `description` or `aside` — and otherwise renders it in a
trailing header cell (`children.columns`). Either way it is always
present, so hiding a column never shifts the body. The last displayed
column cannot be hidden.

## Element output

```ts
{
  '@element/table': {
    density: 'comfortable' | 'condensed';  // derived from `compact`
    columnTracks: number[];   // grid-column span for each displayed column
    children: {
      header: Node[];           // one node per column
      rows: Node[][];           // row-major: rows[r][c]
      detail: Node | null;      // active triggerable instance, or null
      rowLinks: Node[] | null;  // one @element/link per row iff the trigger has a link, else null
      pagination: Node | null;  // @element/pagination when overflow.pagination, else null
    };
    onRowClick?: (rowIdx: number) => void; // present iff the trigger has a click (`click` or `peek`)
    rowAriaHasPopup?: 'dialog' | …;        // mirrors the triggerable kind
    expandedRowIdx?: number;               // index of the active row
    columns?: {                            // present iff `displayed_columns` is writable
      displayed: Array<{ id: string; title: string }>; // per header
      available: Array<{ id: string; title: string }>; // every column, authored order
      onChange: (displayed: string[] | undefined) => void; // `undefined` = reset
    };
    sort?: {                               // present iff sort is set + enabled
      column?: string;                     // active sorted column, or undefined
      direction?: 'ASC' | 'DESC';          // active direction, or undefined
      columns: Array<string | null>;       // sortable column id per header (null = inert)
      onSort: (column: string) => void;    // sort/flip a column
    };
    reservedRows?: number;                 // page size; reserves a full page's
                                           // body height so a short last page
                                           // keeps its footprint (pagination only)
    scrollable?: boolean;                  // true iff overflow.scroll
    onScrollTop?: () => void;              // present iff scrollable
    onScrollBottom?: () => void;           // present iff scrollable
  }
}
```

The engine traverses the structured `children` shape during snapshot
construction; each cell is an independent block instance, so heavy
columns (block-rendered cells) don't block lighter ones from settling.
`detail` is `null` until a row is activated; the triggerable's
component (e.g. `@element/drawer`) portals its own surface, so the
table component just keeps `detail` mounted while present.

## File structure

```
table/
├── table_schema.ts         # BlockTableInput / ElementTable + schemas
├── ../cell_column.ts       # CellColumn union + schemas (shared with @block/kv)
├── table_reducer.ts        # Default-exported reducer
├── table_reducer.test.ts   # Engine-based tests
└── README.md
```
