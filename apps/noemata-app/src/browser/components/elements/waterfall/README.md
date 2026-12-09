# @element/waterfall — UI Component

Renders a trace as a **call tree + timeline**: an explicit parent→child
hierarchy on the left, a slim span bar with a trailing duration label on the
right, plus collapsing, virtualization, and interactive viewport controls
(minimap scrubber, crosshair, pan/zoom).

## Architecture

```
WaterfallComponent
├── WaterfallMinimap       — overview + viewport selection (canvas 2D)
├── WaterfallAxis          — time axis with absolute + relative tick labels
└── WaterfallTableRow[]    — virtualized rows (Flex layout)
    ├── Header cell        — WaterfallTreeGuides + expand/collapse toggle + label + badge
    └── Chart cell         — WaterfallBar (bar + dashed lead-in + duration) + WaterfallGridLines + crosshair
```

## Data Pipeline

1. **`buildWaterfallTree(events, display)`** — Converts flat `WaterfallEvent[]` into an ordered `WaterfallRow[]` tree via iterative DFS. Handles orphans (missing parent), self-references, and mutual cycles. Supports `nested` (default) and `flat` display modes.
2. **`collapseRows(rows, threshold)`** — Collapses consecutive same-label sibling rows into a single `CollapsedRow` when their count exceeds the threshold. Computes gap intervals.
3. **Structural parent map** — Derived from row depths; enables ancestor-based collapse filtering and filter-bubbling.
4. **Visible rows** — Computed from collapse state, expanded-collapsed state, and filter query.
5. **Virtualization** — `@tanstack/react-virtual` renders only visible rows, with 20-row overscan.

## Display Modes

- **Nested** (default): DFS tree with depth-based indentation and collapse/expand controls.
- **Flat** (`{ flat: {} }`): All events at depth 0, sorted by start time.

## Collapse Behavior

- **Tree collapse**: Clicking the expand/collapse icon on a parent hides all descendants.
- **Repetition collapse**: When `collapseThreshold` (default: 5) consecutive same-label siblings exist, they're merged into a single `CollapsedRow` with gap visualization.

## Viewport Interaction

- **Minimap**: Pan, resize edges, click-to-center, wheel-to-zoom.
- **Chart area**: Horizontal wheel pans, crosshair follows cursor.

## Span activation

When the block authored a `click` triggerable, the reducer sends
`onHeaderClick`/`onBarClick` (the same handler on both), `rowAriaHasPopup`, the
selected `expandedId`, and `children.detail`. Clickable rows get a pointer
cursor and advertise `aria-haspopup`; the selected row draws on `bg.emphasized`
across both cells. `children.detail` is the span-scoped surface (a drawer) — it
portals its own DOM, so the component just parks it in a `hidden` div at the
root, outside any row, where no row handler can see its events.

## Color

Spans are colored with the **same mechanism as the service map**:
`resolveNodePalette` maps each event's color to a Chakra `colorPalette` (neutral
events → `gray`), set on the row so children draw from its surface roles. The bar
fill (and minimap bar) uses `colorPalette.solid` for status spans and the calm
`fg.muted` for neutral ones — gray's `.solid` is too loud, so a status span always
reads louder than an unknown one. Structural chrome — the tree lines and the
minimap viewport border — is neutral `border.emphasized`. The minimap canvas can't
read `colorPalette` tokens, so it resolves the equivalent CSS variable via
`resolveNodeCSSColor`.

## Tree hierarchy lines

`compute_tree_guides.ts` reduces the DFS row list to a per-row boolean array of
vertical continuations (one per indentation column, empty for roots / flat
display); `waterfall_tree_guides.tsx` renders those as **contiguous** vertical +
horizontal strokes. The geometry is toggle-aligned: each column is `TREE_STEP`
(16px) wide, a parent's vertical runs down the center of its own toggle column,
and the child elbow's horizontal stub meets the toggle column's left edge — so the
lines point straight at the expand/collapse control.

## Styling

All components use Chakra UI style props with semantic tokens (`bg`, `fg.muted`, `border`, etc.). The minimap canvas is the only exception — it uses `resolveNodeCSSColor()` to resolve tokens to raw CSS variable strings for Canvas 2D rendering.

## Key Files

| File                        | Purpose                                    |
| --------------------------- | ------------------------------------------ |
| `waterfall.ts`              | Shared types, `resolveHeader`, `TREE_STEP` |
| `build_waterfall_tree.ts`   | DFS tree construction                      |
| `collapse_rows.ts`          | Repetition collapsing                      |
| `compute_tree_guides.ts`    | Per-row hierarchy guide geometry           |
| `use_waterfall_viewport.ts` | Viewport state (pan, zoom, clamp)          |
| `waterfall_component.tsx`   | Main component                             |
| `waterfall_table_row.tsx`   | Memoized row component                     |
| `waterfall_tree_guides.tsx` | Draws the contiguous tree hierarchy lines  |
| `waterfall_bar.tsx`         | Span bar + lead-in + duration label        |
| `waterfall_axis.tsx`        | Time axis + grid lines                     |
| `waterfall_minimap.tsx`     | Overview minimap                           |
| `waterfall_tooltip.tsx`     | Hover tooltip                              |

Color mapping uses shared utilities from `../util/resolve_color_token.ts` (`resolveNodePalette` for the row's `colorPalette`, `resolveNodeCSSColor` for the minimap canvas).
