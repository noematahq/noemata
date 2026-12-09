# `@block/plot`

The general-purpose chart, built on Observable Plot. A single chart is one
**mark** — a tagged `line_y` / `area_y` / `bar_y` / `bar_x` / `cell` / `dot` /
`rect` / `rule_y` / `rule_x` — that carries its own data (`from`), its channels
(`x`, `y`, `color`, …), and its `scales`. To overlay several marks on one set of
axes, wrap them in `multi` with a shared `from`/`scales`.

## Authored input

A single mark unwraps to a bare tagged mark:

```jsonc
{
  "@block/plot": {
    "line_y": {
      "from": { "@expr/query": "SELECT _ts, count FROM requests" },
      "x": "_ts",
      "y": "count",
      "scales": { "y": { "label": "Requests" } },
    },
  },
}
```

`multi` overlays several marks sharing one set of axes:

```jsonc
{
  "@block/plot": {
    "multi": {
      "from": { "@expr/query": "SELECT _ts, p50, p95 FROM latency" },
      "marks": [
        { "line_y": { "y": "p50", "label": "p50" } },
        { "line_y": { "y": "p95", "label": "p95" } },
      ],
    },
  },
}
```

- **Channels** map columns or `{ literal }` constants to visual roles. They
  include value axes (`y` for `*_y`, `x` for `bar_x`, `color` for `cell`), the
  domain axis, style options, and series options (`z`, `label`). A value channel
  can name several columns to draw one series per column.
- **`from`** can name a context table, query expression, or inline data table.
  Channels then name columns in the result. A view-table name lets channels use
  SQL expressions; the plot selects each expression as an output column.
- **`scales`** (`x`, `y`, `color`) set scale options. When omitted, scales follow
  the mark geometry. A timeseries defaults its domain axis to the time bucket.
- **`fx` / `fy`** on a bar, line or area split the frame into facets — one band
  per value, every other scale shared. `fy` on a `line_y` / `area_y` / `bar_y`
  stacks a small multiple per row over a shared x axis. The y axis is hidden by
  default. Set `scales.fy.row_height` (rows, like `"12r"`) to size the chart from its row count. An
  annotation without a facet channel repeats in every facet, with its caption
  pinned to the top row. `changes` uses the mark's facets to place each marker
  in its corresponding row.
- **`changes`** on a series mark (`line_y`, `area_y`, or `bar_y`) draws detected
  changes as severity-colored rules. Provisional changes use dashed rules, and
  transient changes include a dot at the excursion. Set `changes: true` to use
  detector defaults or provide an object to configure detection.
- **`compact: true`** renders a sparkline, e.g. inside `@block/stat`. It draws a
  baseline and, for continuous y scales, horizontal grid lines at lower opacity
  than the data. It omits tick marks, tick labels, and axis titles. The plot is
  centered vertically in the space its host provides.
- **`scales.y.axis: "bars"`** (or `{ bars: "prefer_inside" }`) places category
  labels on horizontal bars. Labels move to the other side when they do not fit.

## Time-series data

When a query returns a bucketed table, the plot fills missing buckets for marks
that use the time axis. Bars and areas use `0`; lines and cells use `null` to
leave a gap. An authored `fill` overrides this default. Plots over unbucketed
tables do not fill gaps.

The time axis uses the query's bucket grid, including when a query returns no
rows. A shifted series is aligned to the active timerange before rendering.

## Reading a heatmap

A `cell` mark colors each cell by its value. Its tooltip shows the band's range
when the axis has a numeric `domain`; otherwise it shows the band value. Set
`scales.color.format` to format cell values. If omitted, the plot uses a
declared format when the color channel's source columns agree.

## A band axis drawn on the bars

The `bars` axis places each category label at the end of its bar. Set
`{ bars: 'prefer_inside' }` to prefer labels inside the bars; labels move outside
when they do not fit. Label text uses the axis format and selects a contrasting
foreground or background color.

## Brushes

An axis `brush` can change the timerange or filter data. A `timerange` brush
updates the nearest crosshair scope. A `filter` brush updates the nearest
`FilterContext`.
