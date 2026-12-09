# @block/timeline

Displays detection events such as alert transitions, change points, deploys and error bursts. Set `rail` for a horizontal timeline or `tall` for a latest-first feed. Both variants accept shared channel props (`from`, `x1`, `x2`, `window`, `label`, `severity`, `detail`, `transition`, `before`, `after`, `defer`, `click`, `link`, `as`, `empty`) and panel props (`id`, `title`, `description`, `aside`, `chrome`) inside the selected variant. `rail` also accepts `fy`, `scales`, `labels` and `chips`; `tall` accepts `append`, `compact`, `row_height` and `overflow`.

## Shared props

| Prop              | Required | Type                            | Description                                                                                                                                                                        |
| ----------------- | -------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`            | ✓        | ExpressibleDataTable            | The events, e.g. rows from the `alerts`/`changes` views.                                                                                                                           |
| `x1`              | ✓        | QueryValueExpression            | Column expression for the event's moment. Epoch ms or ISO/date values.                                                                                                             |
| `x2`              |          | QueryValueExpression            | Column expression for the end of a window event. Read only on rows whose `window` reading is true; a null reading there is a window still in progress. Requires `window`.          |
| `window`          |          | QueryValueExpression            | Column expression that is true on rows drawn as a window from `x1` to `x2`, tinted in the event's severity. Other rows are point events.                                           |
| `label`           | ✓        | QueryValueExpression            | Column expression for the event's display label.                                                                                                                                   |
| `severity`        |          | QueryValueExpression            | `critical` \| `warning` \| `ok` \| `info` \| `neutral`; anything else renders `neutral`.                                                                                           |
| `detail`          |          | QueryValueExpression            | Caption detail for the hover card.                                                                                                                                                 |
| `transition`      |          | QueryValueExpression            | The row's alert transition (`fired`, `escalated`, `de-escalated`, `resolved`, `retired`), a badge before a feed row's label.                                                       |
| `before`, `after` |          | QueryValueExpression            | The change as a before → after pair (hover card).                                                                                                                                  |
| `defer`           |          | `Record<string, TimelineDefer>` | Column sets loaded non-blockingly and left-joined by `on` keys — same shape as `@block/table`'s `defer`. Tall's `append` block reads from a defer entry's joined column.           |
| `event_trigger`   |          | row trigger                     | What activating an event does: `{ click }` opens a triggerable, `{ link }` navigates, and `{ peek: { click, link } }` supports both. Uses the same trigger arms as `@block/table`. |
| `as`              |          | As<'selected'>                  | Publish named outputs. A bare string binds the clicked event's row.                                                                                                                |
| `empty`           |          | VizEmpty                        | Authored empty state when the source resolves to no events.                                                                                                                        |

## Rail-only props

| Prop                   | Required | Type                 | Description                                                                                                   |
| ---------------------- | -------- | -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `fy`                   |          | QueryValueExpression | Column expression naming the row an event is drawn in. Each distinct reading is one line of markers.          |
| `scales.fy.domain`     |          | ExpressibleDomain    | The rows and their order. Omitted, the distinct `fy` readings, sorted.                                        |
| `scales.fy.axis`       |          | boolean              | `false` hides the row titles.                                                                                 |
| `scales.fy.row_height` |          | Rows                 | Height of each row, such as `'20r'`. Omitted, the rows divide the block's height.                             |
| `labels.pipeline`      |          | ExpressionOperator[] | Operators run over the events table to build the labels table. Omitted, the labels table is the events table. |
| `labels.text`          | ✓        | QueryValueExpression | Column holding the caption. Rows with an empty caption are skipped.                                           |
| `labels.x`             |          | QueryValueExpression | Column holding the label's moment. Omitted, the earliest covered event's moment.                              |
| `labels.severity`      |          | QueryValueExpression | Column holding the label's severity. Omitted, the highest covered severity.                                   |
| `labels.count`         |          | QueryValueExpression | Column holding how many events the label stands for; above 1 the caption reads `×N`.                          |
| `labels.side`          |          | QueryValueExpression | Column holding `above` or `below`. Any other reading lets the label take either side.                         |
| `labels.on`            |          | `string \| Record`   | Key columns linking a pipelined label to its events, same shape as `defer.on`. Omitted, every event matches.  |
| `labels.x1`, `x2`      |          | QueryValueExpression | Columns bounding the covered events' moments, inclusive.                                                      |
| `labels.trigger`       |          | row trigger          | Caption trigger, resolved against the label's row. Replaces the block's `event_trigger` on captions.          |
| `chips.pipeline`       | ✓        | ExpressionOperator[] | Operators run over the events table to build the chips table.                                                 |
| `chips.label`          | ✓        | QueryValueExpression | Column holding the chip text.                                                                                 |
| `chips.count`          |          | QueryValueExpression | Column holding the chip's count.                                                                              |
| `chips.severity`       |          | QueryValueExpression | Column holding the chip's severity. Omitted, the highest covered severity.                                    |
| `chips.on`             |          | `string \| Record`   | Key columns linking a chip to its events. Defaults to the `label` column.                                     |

## Tall-only props

| Prop                 | Type                     | Description                                                                                                                                |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `append`             | Block                    | A block reduced once per row, right-aligned, with each event's fields (and joined defer columns) bound in context.                         |
| `compact`            | Expressible<boolean>     | One-line rows, no caption, smaller marker. Defaults to `false`.                                                                            |
| `row_height`         | `'auto' \| '1' \| '1.5'` | Row height in text-line multiples. `'auto'` picks `'1.5'` with a caption, `'1'` otherwise.                                                 |
| `overflow.cap.rows`  | number                   | Cap the feed at N latest rows (default 8); the overflow becomes a `… N more` link.                                                         |
| `overflow.cap.click` | Triggerable              | Activator for the `… N more` link. When set, the link opens the triggerable (a drawer, typically); otherwise it expands the feed in place. |

## Encoding

Severity determines color. Markers use bordered circles; label chips use a 2 px color bar. Both use the `annotation_severity` palette. Map source severity values to the block's `critical`, `warning`, `ok`, `info`, or `neutral` values in the query.

## Labels and chips

`labels` and `chips` use tables derived from the events. Without a `pipeline`, labels use the events table. Pipeline operators run over the events in memory when supported. A from-less `@expr/query` step can group, sort, and limit; unsupported steps run in the database with the events as an external table.

The rail places labels in table order. For each label, it chooses the side and tier with the least horizontal shift from the label's moment, checking lower tiers first. Labels that fit no tier are omitted. Events without a covering label appear as markers without captions. Captions are at most 240 px wide and never wider than the rail. Longer captions end in an ellipsis; the hover card shows the full text.

The `side` value fixes a label above or below the rail. When no label is fixed below, all labels render above the rail. When every label is fixed below, they render below it. If labels use both sides, each side gets half the strip height and the rail sits in the middle. The rail position depends on strip height and fixed sides.

A label or chip covers events whose `on` key values match. Null keys never match. A label's `x1` and `x2` further restrict coverage to events within that span. Hovering a caption highlights its covered events; hovering an event highlights the captions that cover it.

Chips stay on one row. Chips that do not fit move into a `+N` menu in table
order. Selecting a menu entry toggles its chip.

Clicking a chip hides its covered events on this rail, including their windows, and every caption whose covered events are all hidden. The hidden set is keyed by chip label and is local to the rendered rail. Hovering a shown chip fades the markers and captions outside its covered events.

## Rows

`fy` names a column of the events table. Each distinct reading becomes a row of markers with its own caption tiers. The rows share the chip strip and a time axis below the last row. Each event appears in the row selected by its `fy` reading. A null reading selects the row with an empty title.

`scales.fy.domain` lists rows in display order. Listed rows render even when they have no events. Events with readings outside the domain are omitted, including their windows. Without `domain`, rows are the distinct readings in ascending order; rows without events in the window are absent.

Row titles appear in a gutter left of the rows, vertically centred on each row's line. The gutter fits titles up to 96 px. Longer titles are truncated with an ellipsis; the `title` attribute contains the full text. `scales.fy.axis: false` hides the titles and gutter.

Without `scales.fy.row_height`, rows divide the height remaining after the chips and axis. Each row lays out captions like a single rail. `labels.side` applies within that row.

With `fy`, `labels.pipeline` runs once per row over that row's events. Each resulting caption appears in that row and covers only its events. Without a pipeline, each event's caption appears in the event's row. Chips are computed once over all events and hide or fade events across every row.

Each row is a separate keyboard stop: arrow keys step through the events of the focused row.

## Windows

An event with a truthy `window` value (`true` or `1`) spans from `x1` to `x2`. Its marker sits at `x1`; the span uses the event's severity color. A null `x2` draws an ongoing window to the domain edge. Other rows ignore `x2`, so one table can contain both point events and windows.

Hovering inside a window selects its event when no marker is nearby. The narrowest window wins when windows overlap. The tooltip shows its start, end (`ongoing` while open), and duration. Hovered or selected events and events covered by a hovered caption use a darker span. In the tall feed, each rail segment uses the most severe window that contains both adjacent rows.

## Time domain

The rail maps the active timerange (`TimerangeContext`) to its width. Without a timerange, it uses the padded data extent. Events outside the domain are omitted, and window spans are clipped to it. The tall feed uses the same domain for its sparkline x-axis when the sub-table contains matching time samples.

## Tall layout

The tall variant shows a latest-first event feed beside a center rail. Each rail segment uses the severity color of the most severe window covering both adjacent rows. Each row shows a severity ring, a transition badge when the row carries one, the label, and a `time · before → after` or `time · detail` caption.

`append` is reduced in a scope where the event's fields (and any `defer`-joined columns) are bound as `@expr/literal` context values. Common shapes: `@block/plot` reading a nested spark column, `@block/kv` on selected fields, `@block/stat` on a value.

## Deferred columns

`defer` uses the `@block/table` shape: `Record<name, { from, on }>`. Each entry loads without blocking the feed, then left-joins to events by its `on` keys. Rows reserve space for `append` content while deferred columns load.

## Interaction

Hovering within 28 px of the rail selects the nearest event and shows its marker and hover card. Hover cards are not pinned. Tall rows are hover targets, and their captions remain visible.

The `click` arm of `event_trigger` opens its triggerable with the event's row bound. On the rail, it applies to the hovered event; in the tall layout, it applies to the clicked row. `as` publishes the clicked row as a single-row `selected` table.

The `link` arm makes each event a link resolved against its row. On the rail, every event has an anchor in the marker band, and the hovered or focused event's anchor covers the band. One anchor is the tab stop. Arrow keys move focus to the previous or next event; Enter follows the focused event's link. In the tall layout, each row is a link.

Rail captions use their own interaction when configured:

- `labels.trigger` takes the same arms as the block's `event_trigger`, resolved against the label's row.
- Without it, the caption opens the `click` of the block's `event_trigger`. The block's `link` does not apply to captions.

A `peek` trigger keeps an anchor on each event and caption. A click or Enter without a modifier key opens the triggerable. Modified clicks or Enter, middle clicks, and the context menu follow the link.

## Example — tall with an append plot

```jsonc
{
  "@block/timeline": {
    "tall": {
      "from": {
        "@expr/query": {
          "from": "alerts",
          "select": [
            {
              "as": {
                "at": "Timestamp",
                "title": "AlertName",
                "level": "Level",
                "instance": "Instance",
              },
            },
          ],
          "where": "Kind IN ('fired', 'resolved')",
        },
      },
      "x1": "at",
      "label": "title",
      "severity": "level",
      "append": {
        "@block/plot": { "line_y": { "from": "series", "x": "at", "y": "DurationP95" } },
      },
      "overflow": { "cap": { "rows": 6 } },
      "defer": {
        "latency": {
          "from": {
            "@expr/query": {
              "from": "backend_latency",
              "select": [
                "Instance",
                {
                  "as": {
                    "series": {
                      "@expr/nest": {
                        "select": ["_time_bucket", "DurationP95"],
                        "group_by": "_time_bucket",
                      },
                    },
                  },
                },
              ],
              "group_by": "Instance",
            },
          },
          "on": "instance",
        },
      },
    },
  },
}
```

## Example — rail

```jsonc
{
  "@block/timeline": {
    "rail": {
      "from": {
        "@expr/query": {
          "from": "alerts",
          "select": [
            {
              "as": {
                "at": "Timestamp",
                "title": "AlertName",
                "level": "Level",
                "is_window": "Kind = 'fired' AND State = 'firing'",
                "resolved_at": "anyIf(toNullable(Timestamp), Kind = 'resolved') OVER (PARTITION BY AlertName, Instance, FiredAt)",
              },
            },
          ],
          "where": "Kind IN ('fired', 'escalated', 'resolved')",
        },
      },
      "x1": "at",
      "x2": "resolved_at",
      "window": "is_window",
      "label": "title",
      "severity": "level",
      "labels": {
        "pipeline": [
          {
            "@expr/query": {
              "select": [{ "as": { "title": "title", "events": "count()" } }],
              "group_by": "title",
              "order_by": { "by": { "events": "desc" } },
            },
          },
        ],
        "text": "title",
        "count": "events",
        "on": "title",
      },
      "chips": {
        "pipeline": [
          {
            "@expr/query": {
              "select": [{ "as": { "title": "title", "events": "count()" } }],
              "group_by": "title",
            },
          },
        ],
        "label": "title",
        "count": "events",
      },
      "event_trigger": {
        "click": {
          "@block/drawer": {
            "title": { "@expr/handlebars": "{{title}}" },
            "@block/kv": { "from": "selected" },
          },
        },
      },
      "as": "selected",
    },
  },
}
```
