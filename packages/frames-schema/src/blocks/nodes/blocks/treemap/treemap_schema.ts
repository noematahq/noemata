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
import { hierarchyScalesSchema, type HierarchyScales } from '../hierarchy/hierarchy_scales.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';

/** Props for `@block/treemap`. */
export interface BlockTreemapProps extends VizProps {
  from: ExpressibleDataTable;
  /**
   * Column(s) that define the hierarchy path from root → leaf. A single
   * column produces a flat treemap; an array nests outermost → innermost.
   */
  group: ExpressibleQueryValueExpressionText | ExpressibleQueryValueExpressionText[];
  /** Numeric column whose sum determines cell area. */
  value: ExpressibleQueryValueExpressionText;
  /**
   * Optional column whose value feeds the color scale. When omitted,
   * cells are colored by their top-level group.
   */
  color?: ExpressibleQueryValueExpressionText;
  /**
   * Scales for the chart, mirroring `@block/plot`'s `scales`. A treemap has no
   * positional axes, so only `color` applies: it drives the cell fill —
   * anything `Plot.scale({ color: … })` accepts (`type`, `scheme`, explicit
   * `domain`, `range`, …), plus a `share` key to pool colours with sibling
   * charts. Domain and type are inferred from the data when omitted. `value`
   * carries the measure's `format` — cell labels and tooltips.
   */
  scales?: HierarchyScales;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when the source resolves to no cells. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

export type BlockTreemapInput = BlockTreemapProps;

const blockTreemapInputSchema = ts.exact<BlockTreemapInput>()(
  blocksDocument.def(
    'BlockTreemapInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            group: ts.oneOf([
              expressibleQueryValueExpressionTextSchema,
              ts.array(expressibleQueryValueExpressionTextSchema),
            ]),
            value: expressibleQueryValueExpressionTextSchema,
            color: expressibleQueryValueExpressionTextSchema,
            scales: hierarchyScalesSchema,
            empty: ts.lazy(() => vizEmptySchema),
          },
          { required: ['from', 'group', 'value'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockTreemap = {
  '@block/treemap': BlockTreemapInput;
};

export const blockTreemapSchema = ts.exact<BlockTreemap>()(
  blocksDocument.def(
    'BlockTreemap',
    ts.robject({
      '@block/treemap': blockTreemapInputSchema,
    }),
  ),
);
