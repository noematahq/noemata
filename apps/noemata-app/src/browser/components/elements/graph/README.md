# `@element/graph`

Interactive directed-graph visualization built on [ReactFlow](https://reactflow.dev/)
with [ELK.js](https://github.com/kieler/elkjs) for automatic layout.

## Architecture

```
graph_component.tsx   — Main component (ReactFlowProvider + GraphInner)
graph_chip_node.tsx   — Chip node renderer (labelled card, the default)
graph_node.tsx        — Circle node renderer (hollow ring + label)
graph_group_node.tsx  — Group box drawn behind its vertices
graph_edge.tsx        — Custom edge renderer (smooth-step or bezier)
graph_layout.ts       — ELK.js layout computation (async)
graph_constants.ts    — Shared sizing constants and the chip sizes
```

## Interaction

- **Hover highlight**: hovering a node dims all non-adjacent nodes and edges.
  Adjacency is computed from the edge list and turned into a stylesheet rule
  (`graph_dimming.ts`) that matches the ReactFlow wrappers by `data-id`, so a
  hover does not render the nodes and edges again.
- **Tooltips**: nodes with `tooltip` content show a floating panel that
  follows the mouse cursor. The tooltip uses a global `mousemove` listener
  with a ref to the hovered node ID to avoid re-subscribing on every state change.
- **Click**: `onNodeClick` callback fires when a node is clicked.
- **Fit view**: the viewport fits, without animation, after the ELK layout completes
  (once per layout computation, with a 50ms debounce to let ReactFlow settle). It
  never zooms in past 1 or out past 0.5. A refresh that keeps the layout leaves the
  viewport alone.

## Layout

Layout is computed asynchronously via ELK.js. Supported algorithms:

| Algorithm | ELK class                 | Edge type  |
| --------- | ------------------------- | ---------- |
| `layered` | `org.eclipse.elk.layered` | bezier     |
| `tree`    | `org.eclipse.elk.mrtree`  | smoothstep |
| `force`   | `org.eclipse.elk.force`   | bezier     |

`layered` uses `LINEAR_SEGMENTS` node placement, packs disconnected components,
and routes edges as polylines with 3 crossing-minimization passes. ReactFlow
draws the edges, so ELK's own routes are never read, and on graphs of 100
vertices this cuts the layout time by about a third at the same number of
crossings. The remaining diagonal edges are intrinsic to fan-out (a node with N
children forces those children to spread across the next layer).

## Groups

With `layered`, vertices that share a non-empty `group` label appear inside
one box. ELK lays out each box with its vertices, and edges between groups
affect layer placement. Each box uses the root spacing options and reserves
`GROUP_PADDING.top` for its label. `computeLayout` returns absolute vertex
positions and one box per group. `tree` and `force` ignore group labels.

Each box is a ReactFlow node of type `graphGroup` at `zIndex: -1`, below the
edges. Pointer events pass through the box, preserving canvas hover and panning.
Hover dimming leaves group boxes undimmed. When `onGroupClick` is set, the
caption becomes a button that calls the callback with the group label.

Node handles follow `layout.direction` (e.g. `RIGHT` ⇒ target on the left,
source on the right) so edges meet nodes on the correct side.

## Chip size

`layout.chip_size` (`xs`, `sm`, `md`, `lg`; default `lg`) selects the chip
footprint from `CHIP_SIZES`, from 176×48 down to 144×24 with gaps that shrink
alongside. Widths and heights are multiples of the 4px unit. The graph is laid
out once at that size; when it is larger than the pane the viewport zooms out to
fit it, down to 0.5, so a graph with many vertices reads better at `xs`. Edge
strokes and arrowheads scale with the chip height. Every size draws the vertex
icon.

## Layout reuse

Vertex positions depend on the graph's shape and on `layout`, not on titles,
colours or weights. The component keeps the last layout, keyed by the vertex ids,
the edge endpoints and the layout options, and a refresh with the same shape
reuses it instead of running ELK again. That refresh also leaves the viewport
where it is, and it reuses the ReactFlow node and edge objects whose values did
not change (`graph_reuse.ts`), so only the changed ones render.

## Node styles

`layout.node_style` selects the vertex shape (both honor status `color` + `icon`):

| Style    | Shape                                                  |
| -------- | ------------------------------------------------------ |
| `chip`   | Wide labelled card with a status left-stripe (default) |
| `circle` | Hollow status ring with the label below                |

## Colors & color mode

ReactFlow's `colorMode` prop is driven from the app's `useColorMode()` so that
ReactFlow's own `light`/`dark` root class agrees with Chakra's color-mode class.
Without this, ReactFlow defaults to `light` and forces every Chakra token in the
graph subtree to its light value (white canvas, light nodes) even in dark mode.

Nodes are drawn as hollow status rings — a neutral `bg` interior with a colored
border and matching glyph — rather than saturated fills, to match the app's
restrained aesthetic. Colors use the shared utilities from
`elements/util/resolve_color_token.ts`:

- **Nodes**: `resolveNodePalette` maps the color to a Chakra `colorPalette`;
  the ring uses `colorPalette.solid` and the glyph `colorPalette.fg`. The
  neutral `gray` palette (uncategorized nodes) instead uses calm
  `border.emphasized` / `fg.muted` so status nodes always read louder.
- **Edges**: `resolveAccentCSSColor` (inline styles required by ReactFlow),
  defaulting to `border.emphasized`.
