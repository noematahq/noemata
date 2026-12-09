import { ts } from '@noemata/tinyschema';
import {
  expressibleDataTableSchema,
  expressibleQueryValueExpressionTextSchema,
  type ExpressibleDataTable,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import type { Triggerable } from '../../triggerable.ts';
import { triggerableSchema } from '../../triggerable.ts';

export type GraphLayoutAlgorithm = 'layered' | 'tree' | 'force';
export type GraphDirection = 'DOWN' | 'UP' | 'LEFT' | 'RIGHT';
export type GraphNodeStyle = 'chip' | 'circle';

/** Footprint of a `chip` vertex: `xs` is 144×24, `sm` 144×32, `md` 144×40 and `lg` 176×48 (px). */
export type GraphChipSize = 'xs' | 'sm' | 'md' | 'lg';

/** Authored layout configuration for `@block/graph`. */
export interface GraphLayoutConfig {
  algorithm?: GraphLayoutAlgorithm;
  direction?: GraphDirection;
  /** Vertex shape: a wide labelled card (`chip`, default) or a hollow ring (`circle`). */
  node_style?: GraphNodeStyle;
  /** Size of a `chip` vertex. Defaults to `lg`; a graph with many vertices reads better at `xs`. */
  chip_size?: GraphChipSize;
}

const graphLayoutConfigSchema = ts.exact<GraphLayoutConfig>()(
  blocksDocument.def(
    'GraphLayoutConfig',
    ts.object(
      {
        algorithm: ts.string(['layered', 'tree', 'force']),
        direction: ts.string(['DOWN', 'UP', 'LEFT', 'RIGHT']),
        node_style: ts.string(['chip', 'circle']),
        chip_size: ts.string(['xs', 'sm', 'md', 'lg']),
      },
      { additionalProperties: false },
    ),
  ),
);

/** A group label column and an optional caption triggerable. */
interface GraphNodeGroupBy {
  /** Column holding the vertex's group label. */
  by: ExpressibleQueryValueExpressionText;
  /**
   * Triggerable activated by clicking a group's caption. Its context includes
   * the metadata row of the group's first vertex. Read fields that have one
   * value across the group, such as the `by` column.
   */
  click?: Triggerable;
}

/** A group label column or a column with a caption triggerable. */
export type GraphNodeGroup = ExpressibleQueryValueExpressionText | GraphNodeGroupBy;

const graphNodeGroupSchema = ts.exact<GraphNodeGroup>()(
  blocksDocument.def(
    'GraphNodeGroup',
    ts.oneOf([
      expressibleQueryValueExpressionTextSchema,
      ts.object(
        { by: expressibleQueryValueExpressionTextSchema, click: ts.lazy(() => triggerableSchema) },
        { required: ['by'], additionalProperties: false },
      ),
    ]),
  ),
);

/** Returns the group column and optional caption triggerable. */
export function normalizeGraphNodeGroup(group: GraphNodeGroup | undefined): {
  by: ExpressibleQueryValueExpressionText | undefined;
  click: Triggerable | undefined;
} {
  if (typeof group === 'object' && 'by' in group) {
    return { by: group.by, click: group.click };
  }
  return { by: group, click: undefined };
}

/**
 * Node-metadata slot: a table with one row per vertex, keyed by the `id`
 * column. Its ids must match the values `source`/`target` produce; endpoints
 * without a matching row still render as plain (non-clickable) vertices.
 */
interface GraphNodesInput {
  from: ExpressibleDataTable;
  /** Column holding the vertex id. */
  id: ExpressibleQueryValueExpressionText;
  /**
   * Column holding an icon name for the vertex — a Lucide name, or a
   * `telemetry.sdk.language` value. Vertices whose row resolves to an empty or unknown name
   * keep the default glyph, so a partially-attributed column degrades per
   * vertex rather than all-or-nothing.
   */
  icon?: ExpressibleQueryValueExpressionText;
  /** Column holding a `BackgroundColor` tone for the vertex's stripe and glyph. */
  color?: ExpressibleQueryValueExpressionText;
  /**
   * Column containing each vertex's group label. With `layered`, vertices that
   * share a non-empty label appear in a box captioned with that label. Empty
   * labels and vertices without metadata rows remain outside the boxes. `tree`
   * and `force` ignore the column. Use `{ by, click }` to make captions
   * clickable.
   */
  group?: GraphNodeGroup;
  /**
   * Per-vertex activator. Every vertex that has a metadata row becomes
   * clickable; clicking one activates the triggerable (e.g. opens the drawer)
   * with the context extended with every field of that vertex's row. It lives
   * here because that row is what the activation carries — a vertex the nodes
   * table doesn't describe has nothing to open.
   */
  click?: Triggerable;
}

const graphNodesInputSchema = ts.exact<GraphNodesInput>()(
  blocksDocument.def(
    'GraphNodesInput',
    ts.object(
      {
        from: expressibleDataTableSchema,
        id: expressibleQueryValueExpressionTextSchema,
        icon: expressibleQueryValueExpressionTextSchema,
        color: expressibleQueryValueExpressionTextSchema,
        group: ts.lazy(() => graphNodeGroupSchema),
        click: ts.lazy(() => triggerableSchema),
      },
      { required: ['from', 'id'], additionalProperties: false },
    ),
  ),
);

/** Props for `@block/graph`. */
export interface BlockGraphProps extends VizProps {
  from: ExpressibleDataTable;
  source: ExpressibleQueryValueExpressionText;
  target: ExpressibleQueryValueExpressionText;
  color?: ExpressibleQueryValueExpressionText;
  /**
   * Edge-weight channel — a numeric column; stroke width scales with the
   * square root of the value, normalised across the rendered edges.
   */
  weight?: ExpressibleQueryValueExpressionText;
  /** Vertex metadata rows, and what clicking a vertex opens. See {@link GraphNodesInput}. */
  nodes?: GraphNodesInput;
  layout?: GraphLayoutConfig;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when the source resolves to no vertices. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

export type BlockGraphInput = BlockGraphProps;

const blockGraphInputSchema = ts.exact<BlockGraphInput>()(
  blocksDocument.def(
    'BlockGraphInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            source: expressibleQueryValueExpressionTextSchema,
            target: expressibleQueryValueExpressionTextSchema,
            color: expressibleQueryValueExpressionTextSchema,
            weight: expressibleQueryValueExpressionTextSchema,
            nodes: graphNodesInputSchema,
            layout: graphLayoutConfigSchema,
            empty: ts.lazy(() => vizEmptySchema),
          },
          { required: ['from', 'source', 'target'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockGraph = {
  '@block/graph': BlockGraphInput;
};

export const blockGraphSchema = ts.exact<BlockGraph>()(
  blocksDocument.def(
    'BlockGraph',
    ts.robject({
      '@block/graph': blockGraphInputSchema,
    }),
  ),
);
