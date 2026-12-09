# @block/waterfall

Renders a waterfall / Gantt-style visualization of timed span events (e.g. OpenTelemetry traces).

## Props

| Prop        | Required | Type                 | Description                                                                                    |
| ----------- | -------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| `from`      | ✓        | ExpressibleDataTable | Table identifier or expression resolving to a DataTable.                                       |
| `x1`        | ✓        | QueryValueExpression | Column expression for the start timestamp.                                                     |
| `x2`        | ✓        | QueryValueExpression | Column expression for the end timestamp.                                                       |
| `y`         | ✓        | QueryValueExpression | Column expression for the unique span/event id.                                                |
| `label`     | ✓        | QueryValueExpression | Column expression for the span's display label.                                                |
| `subtitle`  |          | QueryValueExpression | Column expression for a second line under the label. Grows every row to two lines.             |
| `color`     |          | QueryValueExpression | Column expression driving the bar's fill, through `scales.color`.                              |
| `parent_id` |          | QueryValueExpression | Column expression for the parent span id.                                                      |
| `scales`    |          | WaterfallScales      | Colour scale for the `color` channel.                                                          |
| `click`     |          | Triggerable          | Per-span activator. Clicking a span's label or bar opens it with the span's fields in context. |
| `as`        |          | As<'selected'>       | Publish named outputs into the subtree. A bare string binds the clicked span's row.            |

`x1` / `x2` are read by `readEpochMillis` against the column's Arrow type:
epoch milliseconds as a `number` or a `bigint` (every 64-bit ClickHouse column
reads as `bigint`), a `DateTime` column as epoch seconds, an ISO date string, or
a `Date`. Any other value fails the block, naming its channel, column and row.
`parent_id` defaults to `null` (root events) when omitted or empty.

## Label and subtitle

`label` is the span name. `subtitle` adds a smaller, muted second line beneath
it. When `subtitle` is authored, all rows reserve space for that line, including
rows whose column value is empty. The panel prop `description` supplies tooltip
text next to the title.

Both lines truncate to the label column's width. Hover a row to read the full
label and subtitle alongside the span's timings.

## Colour

`color` names the column to map to span colors. Numeric values use a continuous
scale by default; set `type` to `threshold` or `quantile` for bins. Other values
use one color per distinct value. Set `share` to reuse colors across charts or
use `range: { palette: "outcome" }` for standard outcome colors.

Spans without a color value use `fg.muted`. The scale adds a legend for
categorical values and authored threshold bins.

## Span click

Click a span's label or bar to activate `click` with that span's row fields in
context. Synthetic rows without a source row do not activate it.

`as` publishes the selected span as a single-row table named `selected`.

```json
{
  "@block/waterfall": {
    "from": "spans",
    "x1": "Start",
    "x2": "End",
    "y": "SpanId",
    "label": "SpanName",
    "parent_id": "ParentSpanId",
    "as": "selected",
    "click": {
      "@block/drawer": {
        "title": { "@expr/handlebars": "{{ServiceName}} · {{SpanName}}" },
        "@block/kv": {
          "from": "selected",
          "columns": [{ "title": "Duration", "value": "DurationMs" }]
        }
      }
    }
  }
}
```

## Example

```json
{
  "@block/waterfall": {
    "from": {
      "@expr/query": {
        "from": "traces",
        "select": {
          "start": "Timestamp",
          "end": "Timestamp + Duration",
          "spanId": "SpanId",
          "spanName": "SpanName",
          "serviceName": "ServiceName",
          "parentSpanId": "ParentSpanId"
        }
      }
    },
    "x1": "start",
    "x2": "end",
    "y": "spanId",
    "label": "spanName",
    "subtitle": "serviceName",
    "color": "serviceName",
    "parent_id": "parentSpanId"
  }
}
```
