# `@block/crosshair`

Establishes a **crosshair scope**: a group of charts that share one synced
hover crosshair + tooltip and one brush target. `@block/page` auto-wraps its
body in a default crosshair, so every page is a scope with no authoring; nest
your own to override the settings for a subtree (it composes via context
shadowing — no de-dup needed).

```ts
{ '@block/crosshair': { topN: 5, brush: false, block: { '@block/grid': { … } } } }
```

## Settings (props)

| Prop      | Default | Description                              |
| --------- | ------- | ---------------------------------------- |
| `enabled` | `true`  | Whether charts answer the pointer at all |
| `top_n`   | `8`     | Max rows shown per tooltip               |
| `brush`   | `true`  | Whether a click-drag commits a selection |

`enabled` and `top_n` govern **every** chart hover readout in scope, not only
the synced crosshair: a categorical `bar_x` has no time axis to sync on, so it
hit-tests bands in its own pixel space (`bar_hit_test.ts`) — but an author who
turned interaction off gets no bar tooltip either. That readout is also on
_outside_ a scope, where there is no shared cursor to sync with.

The brushable axes and what they commit to are declared per-axis on the plot's
scale options (`x.brush` / `y.brush`, an external-variant `BrushOptions`); a
temporal x defaults to `{ timerange: {} }`. See
[`@block/plot`](../plot/README.md).

## Brushing

One drag sweeps a rectangle and **every brushable axis commits** — on a
distribution heatmap that is the time range _and_ the bands it crossed. The
preview rectangle shows exactly what will land: full-height while only x
brushes, a box once y does too.

| Axis kind            | Commits                                                          |
| -------------------- | ---------------------------------------------------------------- |
| continuous (x or y)  | only past a 3px extent — a degenerate range is not a selection   |
| band (a heatmap's y) | the bands the drag crossed, even a flat drag across a single row |

Who dispatches follows the variant, not the axis: `timerange` is scope-level, so
`@block/crosshair` owns it; `filter` is scoped to the plot's **nearest**
`FilterContext` (a plot inside a tab-local context must filter that one), so the
plot's own reducer owns it via `useFilterSlots`, keyed by axis — one live entry
per axis, which a re-brush edits in place and the filter bar can remove. Both speak one currency
(a `ValueRange`), and `@block/plot` resolves each axis's options into a
committer, so the overlay never decodes a variant: a new brush kind is a case in
one dispatcher, not a branch in the render layer.

## How it's built

- The reducer renders a `@block/context` carrying the resolved settings
  (`_crosshair`) wrapped by `@element/crosshair`, and resolves the writable
  timerange subject to build `commitBrush(options, range)` — the dispatcher for
  scope-level brush targets (today `timerange`; `bind` would slot in as a `case`
  here). It drops a range no window can express (open-ended, or zero-width).
- `@element/crosshair` mounts a React `CrosshairProvider` holding the live
  **cursor** and in-progress **selection**. These are ephemeral, pointer-move
  frequency state — they live in React, **not** the engine, so a hover never
  re-cycles the engine or rebuilds the Plot SVG.
- Each `@block/plot` renders an overlay that captures the materialized
  `plot.scale('x'|'y')`, projects the shared cursor into its pixel space, draws
  the synced line + tooltip, and on a drag resolves each axis's pixels to a
  data-space range (`plot_axis_range.ts`) before dispatching it.

## Status / follow-ups

Wired today: the synced crosshair + tooltip (series or heatmap cells),
**timerange** brushing on a temporal x, and **range-filter** brushing on any
numeric axis that declares a field. Declared next steps: an axis-agnostic
overlay (y-temporal / flipped time), the category `IN` variant for non-numeric
bands, sharing the cursor across band-x charts (they hover locally today), and a
table-slice / custom `@block/tooltip` rendering path.
