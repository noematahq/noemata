# `@block/graph`

Directed-graph block. Reads rows from a data table and maps `source`/`target`
columns to graph edges. Vertices are derived from the unique set of `source`
and `target` values in the edge data, optionally enriched by a `nodes` table.

## Schema

Minimal — `from`, `source`, `target`:

```json
{
  "@block/graph": {
    "from": "dependencies",
    "source": "src_service",
    "target": "dst_service"
  }
}
```

With `weight` (edge stroke width scales with the square root of the value)
and a `nodes` table carrying a `click` drawer:

```json
{
  "@block/graph": {
    "from": "dependencies",
    "source": "src_service",
    "target": "dst_service",
    "weight": "calls",
    "nodes": {
      "from": "service_stats",
      "id": "ServiceName",
      "click": {
        "@block/drawer": {
          "title": { "@expr/handlebars": "{{ServiceName}}" },
          "@block/text": "Vertex detail — context carries the node's row."
        }
      }
    },
    "layout": { "algorithm": "layered", "direction": "RIGHT" }
  }
}
```

### Props

| Prop     | Required | Type                                  | Description                                                                                                                                                                                                                                                                                                   |
| -------- | -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`   | ✓        | ExpressibleDataTable                  | Table identifier or expression resolving to a DataTable of edges.                                                                                                                                                                                                                                             |
| `source` | ✓        | QueryValueExpression                  | Column expression for the edge source identifier.                                                                                                                                                                                                                                                             |
| `target` | ✓        | QueryValueExpression                  | Column expression for the edge target identifier.                                                                                                                                                                                                                                                             |
| `color`  |          | QueryValueExpression                  | Column expression for the edge color.                                                                                                                                                                                                                                                                         |
| `icon`   |          | QueryValueExpression                  | Column expression for the edge icon.                                                                                                                                                                                                                                                                          |
| `weight` |          | QueryValueExpression                  | Numeric column; stroke width scales with √value, normalised across the rendered edges.                                                                                                                                                                                                                        |
| `nodes`  |          | `{ from, id, icon?, color?, click? }` | Vertex-metadata table keyed by `id`. Rows without an edge and edge endpoints without a row still render. `icon` and `color` name columns for each vertex's glyph and background tone. When `click` is set, vertices with a metadata row become clickable, and the row's fields extend the activation context. |
| `layout` |          | Object                                | Layout algorithm and direction.                                                                                                                                                                                                                                                                               |

### Layout Config

| Prop         | Default     | Values                                                                          |
| ------------ | ----------- | ------------------------------------------------------------------------------- |
| `algorithm`  | `'layered'` | `'layered'`, `'tree'`, `'force'`                                                |
| `direction`  | `'DOWN'`    | `'DOWN'`, `'UP'`, `'LEFT'`, `'RIGHT'`                                           |
| `node_style` | `'chip'`    | `'chip'`, `'circle'`                                                            |
| `chip_size`  | `'lg'`      | `'xs'` (144×24), `'sm'` (144×32), `'md'` (144×40), `'lg'` (176×48); `chip` only |

Edges referencing non-existent node IDs are silently filtered by the
UI layer during layout computation.

## Pipeline

```
from → DataTable (edges)          nodes.from → DataTable (vertex rows)
        ↓ (source/target/color?/icon?/weight? per row)   ↓ (keyed by nodes.id)
        ├─ GraphEdge[]                                    │
        └─ Map<id, GraphNode> ←──── clickable when a row exists and `nodes.click` is set
        ↓
   @element/graph { nodes, edges, layout, onNodeClick?, children: { detail } }
```

Clicking a clickable vertex activates the `nodes.click` triggerable (e.g. opens the
drawer) with the context extended with every field of that vertex's row —
the same contract as `@block/table`'s row `click`.
