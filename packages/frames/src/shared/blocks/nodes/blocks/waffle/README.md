# @block/waffle

Displays infrastructure entities as a grid with one colored cell per entity.
Optionally groups cells into labeled sections. Cells support hover details,
click actions, and navigation.

## Data contract

`from` must return one row per entity. Duplicate (`group`, `entity`) pairs
throw; aggregate them in the query. The map uses `entity`, `group`, `color` and
optionally `fill`.

## Props

| Prop                         | Type               | Description                                                                                                                                                                                                                                                                               |
| ---------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`                       | data source        | One row per entity.                                                                                                                                                                                                                                                                       |
| `entity`                     | column             | Identity column; one cell per row, default label.                                                                                                                                                                                                                                         |
| `group`                      | column             | Partitions cells into labeled sections, sorted by size.                                                                                                                                                                                                                                   |
| `label`                      | column             | Display name shown as the tooltip header and link label; defaults to `entity`.                                                                                                                                                                                                            |
| `color`                      | column             | Cell fill — numeric (continuous/threshold ramp) or categorical. Omitted → colored by `group`. The cell outline derives from it (a darker shade).                                                                                                                                          |
| `fill`                       | column             | A `0–1` share; the cell fills to it in its own color (clamped; `null` renders solid). Shown as a percent in the tooltip.                                                                                                                                                                  |
| `fill_from`                  | `bottom \| center` | Where a partial `fill` grows from: a bottom-up level (default), or a centred shape scaled area-true by the share.                                                                                                                                                                         |
| `scales`                     | `{color}`          | The color scale — `{ type, domain, range, scheme, share, reverse, n, format }`, same vocabulary as treemap/arc. `share` pools colors frame-wide; `format` renders the measure in tooltip and legend, defaulting to the format a numeric colour column declares (`declaredChannelFormat`). |
| `shape`                      | `square \| hex`    | Cell shape; default `hex`.                                                                                                                                                                                                                                                                |
| `cell_gap`                   | number             | Distance between cells in px; default 0 (contiguous honeycomb/grid).                                                                                                                                                                                                                      |
| `limit`                      | number             | Cap on rendered cells (default 500), proportional across groups; footer reports "Showing N of M".                                                                                                                                                                                         |
| `cell_trigger`               | row trigger        | What activating a cell does: `{ link }` navigates with a real anchor, `{ click }` opens a triggerable such as `@block/drawer` with the row's fields in scope, and `{ peek: { click, link } }` supports both. Uses the same trigger arms as `@block/table`.                                |
| `group_trigger`              | row trigger        | What activating a group label does, with the same arms as `cell_trigger`. The trigger resolves against the group's first cell row, so read only fields with one value across the group, such as the `group` column.                                                                       |
| `legend`                     | boolean            | Shows colour bins or categories and the `fill` swatch above the map. Expressible; defaults to `true`.                                                                                                                                                                                     |
| `empty` / `id` / panel props |                    | The standard viz slots (`title`, `chrome`, …).                                                                                                                                                                                                                                            |

## Example: k8s pods by namespace, colored by CPU

```json
{
  "@block/waffle": {
    "title": "Pod map",
    "from": {
      "query": {
        "from": "metrics_gauge",
        "select": [
          "K8sPodName",
          "K8sNamespaceName",
          { "CpuCores": "avgIfOrNull(Value, MetricName = 'k8s.pod.cpu.usage')" }
        ],
        "where": "K8sPodName != ''",
        "group_by": ["K8sPodName", "K8sNamespaceName"]
      }
    },
    "entity": "K8sPodName",
    "group": "K8sNamespaceName",
    "color": "CpuCores",
    "scales": { "color": { "type": "threshold", "domain": [0.5, 1, 2], "scheme": "oranges" } },
    "empty": "No pods reported in this window.",
    "cell_trigger": {
      "link": {
        "to": {
          "id": "@opentelemetry/k8s/{K8sNamespaceName}/{K8sPodName}",
          "params": {
            "K8sNamespaceName": { "@expr/get": "K8sNamespaceName" },
            "K8sPodName": { "@expr/get": "K8sPodName" }
          }
        }
      }
    }
  }
}
```

The utilization look — each cell filled to a share in its own color:

```json
{
  "@block/waffle": {
    "from": "pods",
    "entity": "K8sPodName",
    "color": "CpuCores",
    "fill": "MemShare",
    "fill_from": "center"
  }
}
```

## Behavior

- **Layout**: groups render as multi-row grids. Cells are contiguous by default
  (`cell_gap: 0`) and do not show inline labels. Hover a cell to see its label.
- **Scale choice**: a metric with absolute meaning (CPU share, disk fullness)
  wants a `threshold` scale with authored breakpoints — an inferred linear ramp
  re-normalizes per window and hides "over the line" states. Threshold scales
  get labeled legend bins; plain linear ramps render no legend.
- **Tooltip**: the header is the cell's `label` (or `entity`) and wraps, clamped to
  two lines. The `color` and `fill` rows are keyed by the title the view scalar
  declares for the column, or by the column name when none is declared. The
  footer is the `group`.
- **Sorting**: groups by size descending; cells within a group by numeric
  `color` descending (nulls last), falling back to `fill`, then label — the
  hottest cells lead each section.
- **Group labels**: a label truncates to its section's width and shows the full
  name on hover. With a `group_trigger`, a `click` opens from the label, and a
  `link` renders the label as an inline link. A link whose target resolves
  empty renders the label as plain text.
- **Filters**: legend entries for a categorical `color` toggle `column = value`
  pills in the frame's filter bar. The pill applies only to the view tables
  that carry the column. The affordance appears only when the column name is a
  string-typed **view column** of some table in the frame.
- **Space overflow**: when even minimum-size cells don't fit, each section is
  capped proportionally and shows a "+N" chip; the footer keeps the honest
  total. Authored `limit` truncates the _data_ the same way (per group,
  hottest kept).
- **`fill` null** renders solid — absence of a share is not "empty".
