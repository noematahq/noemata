# `@block/arc`

Shows part-of-whole data as a pie, donut, or sunburst. Each distinct `group`
becomes a wedge sized by the summed `value`. Multiple `group` columns create
concentric rings in the `sunburst` variant.

## Shapes

The shape is an external variant on the block input (as `@block/plot` tags its
marks); the tag picks only the default hole.

| Tag        | `group`        | `inner_radius`                        | Shape                     |
| ---------- | -------------- | ------------------------------------- | ------------------------- |
| `pie`      | single column  | not exposed (always `0`)              | full pie                  |
| `donut`    | single column  | defaults to `0.6`, author-overridable | donut with a center total |
| `sunburst` | column / array | defaults to `0`, author-overridable   | one ring per group level  |

## Variant body

| Field          | Type                                 | Required | Notes                                                                                                                                                                                              |
| -------------- | ------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`         | `ExpressibleDataTable`               | ✓        | Flat columnar input. Rows are aggregated by the reducer.                                                                                                                                           |
| `group`        | `QueryValueExpressionText` (or `[]`) | ✓        | One slice per distinct value. Array (sunburst only) = innermost → outermost rings.                                                                                                                 |
| `value`        | `QueryValueExpressionText`           | ✓        | Numeric column, **summed** within each leaf group, sets the wedge angle.                                                                                                                           |
| `color`        | `QueryValueExpressionText`           |          | Optional column → color by its value. Omitted → color by top-level group.                                                                                                                          |
| `scales`       | `HierarchyScales`                    |          | `color` (passthrough to `Plot.scale({ color: … })` plus `share` and `format`) and `value` (the measure's `format`). Both default to the format their column declares (`declaredHierarchyFormats`). |
| `inner_radius` | `number`                             |          | Hole ratio in `[0, 1)`. Not accepted by `pie`.                                                                                                                                                     |
| panel props    | `PanelProps`                         |          | `title` / `description` / `chrome` / … — the card, carried in the variant body alongside `id`.                                                                                                     |

## Rendering

Nested groups render as concentric rings. Donuts and sunbursts can show the total
in the center. Wedges wider than about 17° display their percentage of the
total. The color scale, tooltip, and legend use the shared hierarchy settings.
