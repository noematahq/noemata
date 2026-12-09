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

/**
 * Channels shared by every radial shape, mirroring the part-of-whole vocabulary
 * of `@block/treemap` (which shares the same hierarchy foundation).
 */
interface ArcChannels extends VizProps {
  from: ExpressibleDataTable;
  /** Categorical column → one slice per distinct value (drives color + legend). */
  group: ExpressibleQueryValueExpressionText;
  /** Numeric column → slice angle, summed within each distinct `group`. */
  value: ExpressibleQueryValueExpressionText;
  /**
   * Optional column whose value feeds the color scale. When omitted, slices
   * are colored by `group`.
   */
  color?: ExpressibleQueryValueExpressionText;
  /**
   * Scales for the chart, mirroring `@block/plot`'s `scales`. A radial
   * hierarchy has no positional axes, so `color` drives the slice fills —
   * anything `Plot.scale({ color: … })` accepts (`scheme`, explicit
   * `domain`/`range`), plus a `share` key to pool colours with sibling charts —
   * and `value` carries the measure's `format`.
   */
  scales?: HierarchyScales;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when the source resolves to no slices. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

/** Shared open fragment for radial data and presentation channels. */
const arcCommonChannelsSchema = blocksDocument.def(
  'ArcCommonChannels',
  ts.allOf([
    vizPropsSchema,
    ts.object(
      {
        from: expressibleDataTableSchema,
        value: expressibleQueryValueExpressionTextSchema,
        color: expressibleQueryValueExpressionTextSchema,
        scales: hierarchyScalesSchema,
        empty: ts.lazy(() => vizEmptySchema),
      },
      { required: ['from', 'value'] },
    ),
  ]),
);

/** Hole ratio: a fraction of the outer radius, so strictly below a full circle. */
const innerRadiusSchema = ts.number({ minimum: 0, exclusiveMaximum: 1 });

/** A full circle — `inner_radius` isn't exposed, so there is no hole. */
type ArcPie = ArcChannels;

/** A circle with a centered hole whose size the author controls. */
interface ArcDonut extends ArcChannels {
  /** Inner-radius ratio in `[0, 1)`. Defaults to `0.6`; `0` draws a full pie. */
  inner_radius?: number;
}

/** A multi-ring radial hierarchy — `group` may name one column per ring. */
export interface ArcSunburst extends Omit<ArcDonut, 'group'> {
  /**
   * Column(s) that define the hierarchy path from root → leaf. A single column
   * is one ring (a pie); an array nests innermost → outermost.
   */
  group: ExpressibleQueryValueExpressionText | ExpressibleQueryValueExpressionText[];
  /** Inner-radius ratio in `[0, 1)`. Defaults to `0` — the innermost ring is solid. */
  inner_radius?: number;
}

const arcPieSchema = blocksDocument.def(
  'ArcPie',
  ts.object(
    {
      pie: ts.allOf(
        [arcCommonChannelsSchema, ts.robject({ group: expressibleQueryValueExpressionTextSchema })],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['pie'], additionalProperties: false },
  ),
);

const arcDonutSchema = blocksDocument.def(
  'ArcDonut',
  ts.object(
    {
      donut: ts.allOf(
        [
          arcCommonChannelsSchema,
          ts.object(
            { group: expressibleQueryValueExpressionTextSchema, inner_radius: innerRadiusSchema },
            { required: ['group'] },
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['donut'], additionalProperties: false },
  ),
);

const arcSunburstSchema = blocksDocument.def(
  'ArcSunburst',
  ts.object(
    {
      sunburst: ts.allOf(
        [
          arcCommonChannelsSchema,
          ts.object(
            {
              inner_radius: innerRadiusSchema,
              group: ts.oneOf([
                expressibleQueryValueExpressionTextSchema,
                ts.array(expressibleQueryValueExpressionTextSchema),
              ]),
            },
            { required: ['group'] },
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['sunburst'], additionalProperties: false },
  ),
);

/**
 * Input for `@block/arc` — the radial part-of-whole family, as an external
 * variant over the shape (mirroring how `@block/plot` tags its marks). Every
 * shape renders through one `@element/arc`; they differ only in `group`'s
 * arity and the hole.
 */
export type BlockArcInput = { pie: ArcPie } | { donut: ArcDonut } | { sunburst: ArcSunburst };

const blockArcInputSchema = ts.exact<BlockArcInput>()(
  blocksDocument.def(
    'BlockArcInput',
    ts.taggedUnion([arcPieSchema, arcDonutSchema, arcSunburstSchema]),
  ),
);

export type BlockArc = {
  '@block/arc': BlockArcInput;
};

export const blockArcSchema = ts.exact<BlockArc>()(
  blocksDocument.def(
    'BlockArc',
    ts.robject({
      '@block/arc': blockArcInputSchema,
    }),
  ),
);
