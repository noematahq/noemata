# `@block/treemap`

A zoomable treemap for hierarchical area-encoded data — services × hosts, teams × cost centres, regions × clusters × pods, …

## Block input

| Field    | Type                                                     | Required | Notes                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`   | `ExpressibleDataTable`                                   | ✓        | The flat columnar input. Rows are aggregated by the reducer.                                                                                                                                                |
| `group`  | `QueryValueExpressionText \| QueryValueExpressionText[]` | ✓        | Path from root → leaf. A single string is shorthand for a one-level treemap.                                                                                                                                |
| `value`  | `QueryValueExpressionText`                               | ✓        | Numeric column whose **sum** drives cell area.                                                                                                                                                              |
| `color`  | `QueryValueExpressionText`                               |          | Optional column whose value feeds the color scale. When omitted, cells are colored by top-level group.                                                                                                      |
| `scales` | `HierarchyScales`                                        |          | No positional axes. `color`: passthrough to `Plot.scale({ color: … })` (`type`, `scheme`, `domain`, `range`), plus `share` and `format` (tooltip). `value`: the measure's `format` (cell labels, tooltips). |

The hierarchy data model (`buildHierarchy`, `HierarchyNode`) is shared with `@block/arc` — see the [hierarchy foundation](../arc/README.md).

## Aggregation

The reducer (`buildHierarchy`) turns the columnar input into a `HierarchyNode` tree:

- Rows that share a `group` path are summed at the leaf.
- Rows with `null`/`undefined` in any `group` column are skipped (no `"undefined"` spam leaves).
- Rows with a non-finite or non-positive `value` are skipped (d3-hierarchy can't size them).
- The optional `color` column is captured at the leaf for the color scale to consume.

## Coloring

A single Plot color scale drives every cell fill. The `scales.color` prop is forwarded to `Plot.scale({ color: … })` so anything Plot supports — `tableau10`, `viridis`, `turbo`, `RdYlBu`, quantile/threshold types, custom `domain`/`range`, … — is available without bespoke palette code.

Defaults when `scales.color` is not specified:

- with `color` column, all-numeric values → `{ type: 'linear', scheme: 'blues' }`
- with `color` column, otherwise → `{ type: 'categorical', scheme: 'tableau10' }`
- without `color` column → `{ type: 'categorical', scheme: 'tableau10' }`, keyed on each leaf's top-level group name

Text foreground color is derived per-cell from the resolved fill: parse the `#hex` or `rgb(...)` Plot returns, compute luminance, pick black or white. Falls back to the theme's `fg` token when parsing fails.

## Interaction

- **Click a group's header band** → focus zooms to that group.
- **Click a leaf cell** → focus zooms to its parent (i.e. "scope into this group"); falls through to the optional `onLeafClick` only when the parent is already the focus.
- **Breadcrumb** at the top — click any ancestor to zoom back out.
- **Hover** → tooltip headed by the cell's ancestor path (`region / cluster`), over a row with name, formatted value, percent of focus total, and (if present) the formatted color value. The path is what tells you which group a two-level cell named `xhigh` or `S3` belongs to.

## Layout

- d3-hierarchy `treemap()` with the `squarify` tile, sized to the actual viewport in pixels (not virtual coordinates).
- Re-layout fires on resize — cells reconcile by `data.id`, so transitions still glide rather than pop.
- `paddingOuter = 0`, `paddingInner = 0` — inter-cell gaps are painted at render time via a 1px non-scaling stroke on each rect, so the gap stays uniform at every zoom level.
- The only padding is each group's **header band** (`paddingTop`, 22px), and it's conditional: the root never gets one (its name is the breadcrumb's "All"), and neither does a group under 56px wide or tall. A band nobody can letter is a blank strip in the middle of the map.
- `round(true)` for crisp pixel boundaries.
- The zoom maps the focus's **content box** — its rect minus its own header band, read back post-layout as `headerHeight()` — to the viewport. Mapping the full rect instead magnifies that 22px band by the zoom factor, leaving a dead strip across the top that grows with every level you drill into.

## Animation strategy

Two layered CSS transforms drive every animation:

1. **Wrapper transform** — a single `<g style="transform: translate scale">` maps the focused node's rect to the full viewport. Focus changes animate this _one_ element, so the entire view zooms together. GPU-composited.
2. **Per-cell transforms** — each cell rect is a unit `<rect width="1" height="1">` inside a `<g style="transform: translate scale">`. Data refreshes (focus stable, geometry changes) animate each cell's own transform. Text labels likewise sit in a `<g style="transform: translate">` that transitions on the same schedule. No CSS transitions on SVG `x/y/width/height` — those are unreliable / not GPU-friendly.

Visibility of cells outside the focus subtree uses opacity transitions, so siblings of the focused node fly off-screen with the wrapper instead of popping.

Single duration / easing: `450ms cubic-bezier(0.4, 0, 0.2, 1)`. Transform and opacity transitions share the timing so cells move and fade in lockstep.

## Text & overflow

- Labels render in a **separate top-level `<g>`**, _not_ inside the wrapper transform, so they never get stretched or magnified by the zoom.
- Each label group is nested inside an `<svg width={cellW} height={cellH} overflow="hidden">` — a hard clip that guarantees text never bleeds past the cell, even if measurement is one subpixel off.
- Width-aware truncation uses `canvas.measureText` (with the actual document font from `getComputedStyle(body).fontFamily`) and a binary search to find the longest prefix that fits with `…`. The avg-char-width heuristic this replaced wasn't safe enough for digits, currency, percent signs, and proportional fonts.

## Visibility / culling

Cells are filtered to a small working set per focus:

- The focus's full subtree, plus
- The focus's siblings (and their subtrees) — so siblings can animate **out** on zoom-in and **in** on zoom-out, instead of popping.

A group paints only the header band its children leave free — never a rect behind them, which would produce a "double border" at every parent/child boundary. The band is filled with a 22% tint of the group's own color (mixed toward `transparent`, so it lands right in either color mode), or the neutral `bg.muted` under an explicit `color` column, where a group has no color of its own. An unpainted band reads as a gap between blocks; a tinted one reads as the top of the block.

## Lessons learned (don't undo these)

- **Don't animate SVG `width`/`height` via CSS transitions** — even when supported, they're not reliably GPU-accelerated and look choppy with many cells.
- **Don't put HTML inside `<foreignObject>` per cell** — every animation frame re-flows the embedded document; emotion regenerates classes on every render. Use plain SVG `<text>`.
- **A "viewport camera" beats per-cell tweens for the zoom feel** — the d3 zoomable example animates each rect's `x/y/w/h`; we get a better and cheaper effect by animating one wrapper transform and using opacity for enter/exit.
- **Animate two layers** — wrapper transform (focus zoom) and per-cell transforms (data refresh). If you only do one, refreshes don't animate.
- **Lay out at the viewport size, not a virtual canvas** — at virtual = 1000×750 with a 500px viewport, `paddingTop = 24` collapses to ~16 rendered px and text overlaps children. Pin virtual to vp; re-layout on resize; cell ids keep transitions stable.
- **Paint inter-cell gaps as a non-scaling stroke, not as `paddingInner`** — layout-based padding scales with the wrapper zoom, so a 1px gutter widens to 3-4px at high zoom. A 1px `stroke` with `vector-effect="non-scaling-stroke"` stays at 1px in viewport space.
- **Hard-clip text via nested `<svg overflow="hidden">`** — measurement is never perfectly faithful to the font the browser actually paints. Truncate first, then clip belt-and-braces.
- **Reserve a header band only where it can be read, and derive it back from the layout** — a fixed `paddingTop` puts a blank strip above every tiny group, and re-deriving the predicate from rounded rects can disagree with what the layout actually reserved. `headerHeight()` reads the gap the children left, so band and cells can't drift apart.
- **Zoom the content box, not the node's rect** — the two differ by exactly the header band, which the zoom would otherwise magnify into dead space.
- **Use `Plot.scale` for color** — schemes, scale types, and domain/range are all standardized; don't roll your own palette.

## Stories

`treemap_component.stories.tsx` covers:

- k8s pod CPU (two-level, default coloring)
- AWS spend (currency format, color by team)
- Disk usage (three-level drill-down)
- Error-rate heatmap (sequential color via `scales.color`)
- Latency (`'duration'` format)
- Animated refresh (verifies on-data-change transitions)
- Single-column group shorthand
- Forced categorical / sequential color modes (via `scales.color.type`)
- Long tail (groups too small for a header band)
- Empty state

## Unit tests

- `treemap_reducer.test.ts` — hierarchy aggregation, repeated paths, null skipping, color forwarding, single-column shorthand, format forwarding, empty data
- `treemap_layout.test.ts` — `findNodeById`, `headerHeight`, `isVisibleAt`, `collectCells`
