import { ts } from '@noemata/tinyschema';
import {
  expressibleDataTableSchema,
  expressibleQueryValueExpressionTextSchema,
  type ExpressibleDataTable,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  vizEmptySchema,
  type VizEmpty,
} from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  hierarchyColorScaleSchema,
  type HierarchyColorScale,
} from '../hierarchy/hierarchy_color_scale.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import type { Triggerable } from '../../triggerable.ts';
import { triggerableSchema } from '../../triggerable.ts';
import { asSchema, type As } from '../with_as.ts';

/**
 * The named outputs `@block/waterfall` can publish into its subtree via `as`.
 *
 * - `selected` — the clicked span, as a single-row `Table` (null until a span
 *   is clicked). The primary output, so a bare-string `as` binds this.
 */
const WATERFALL_OUTPUTS = ['selected'] as const;
export type WaterfallOutput = (typeof WATERFALL_OUTPUTS)[number];

/** The output a bare-string `as` publishes — the clicked span. */
export const WATERFALL_PRIMARY_OUTPUT: WaterfallOutput = 'selected';

/**
 * Scales for `@block/waterfall`, mirroring `@block/plot`'s `scales` bag. A
 * waterfall's positional axis is time and needs no configuring, so it carries
 * only its colour channel.
 */
interface WaterfallScales {
  /** Scale for the `color` channel. Categorical unless the column is numeric. */
  color?: HierarchyColorScale;
}

const waterfallScalesSchema = ts.exact<WaterfallScales>()(
  blocksDocument.def(
    'WaterfallScales',
    ts.object({ color: hierarchyColorScaleSchema }, { additionalProperties: false }),
  ),
);

/** Props for `@block/waterfall`. */
export interface BlockWaterfallProps extends VizProps {
  from: ExpressibleDataTable;
  x1: ExpressibleQueryValueExpressionText;
  x2: ExpressibleQueryValueExpressionText;
  y: ExpressibleQueryValueExpressionText;
  /** Column expression for the span's display label. */
  label: ExpressibleQueryValueExpressionText;
  /**
   * Column expression for a smaller, muted line under the label. Every row
   * reserves the second line when this channel is authored, including rows
   * whose column value is empty.
   */
  subtitle?: ExpressibleQueryValueExpressionText;
  /**
   * Column expression driving the span's bar colour, through `scales.color` —
   * categorical over the distinct values (colour by service, by status), or a
   * ramp when the column is numeric.
   */
  color?: ExpressibleQueryValueExpressionText;
  parent_id?: ExpressibleQueryValueExpressionText;
  /** Colour scale for the `color` channel. See {@link WaterfallScales}. */
  scales?: WaterfallScales;
  /**
   * Per-span activator. When set, every span row (label and bar alike) becomes
   * clickable; clicking one activates the triggerable (e.g. opens the drawer)
   * with the context extended with every field of that span's row — the same
   * contract as `@block/table`'s row `click`.
   */
  click?: Triggerable;
  /**
   * Publish named outputs into this block's subtree. See {@link As} and
   * {@link WATERFALL_OUTPUTS}; a bare string binds the clicked span.
   */
  as?: As<WaterfallOutput>;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when the source resolves to no spans. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

export type BlockWaterfallInput = BlockWaterfallProps;

const blockWaterfallInputSchema = ts.exact<BlockWaterfallInput>()(
  blocksDocument.def(
    'BlockWaterfallInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            x1: expressibleQueryValueExpressionTextSchema,
            x2: expressibleQueryValueExpressionTextSchema,
            y: expressibleQueryValueExpressionTextSchema,
            label: expressibleQueryValueExpressionTextSchema,
            subtitle: expressibleQueryValueExpressionTextSchema,
            color: expressibleQueryValueExpressionTextSchema,
            parent_id: expressibleQueryValueExpressionTextSchema,
            scales: waterfallScalesSchema,
            click: ts.lazy(() => triggerableSchema),
            as: asSchema(WATERFALL_OUTPUTS),
            empty: ts.lazy(() => vizEmptySchema),
          },
          { required: ['from', 'x1', 'x2', 'y', 'label'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockWaterfall = {
  '@block/waterfall': BlockWaterfallInput;
};

export const blockWaterfallSchema = ts.exact<BlockWaterfall>()(
  blocksDocument.def(
    'BlockWaterfall',
    ts.robject({
      '@block/waterfall': blockWaterfallInputSchema,
    }),
  ),
);
