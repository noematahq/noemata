import { ts, type Schema } from '@noemata/tinyschema';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import {
  plotAnnotationsSchemaFields,
  type PlotAnnotationsField,
} from './annotation/annotation_schema.ts';
import { plotScalesSchema, type PlotScales } from './plot_scale.ts';
import {
  markChannelsRequireFrom,
  plotCalendarMarkSchema,
  plotMarkDataFields,
  plotMarkVariantSchemas,
  plotOptionsFields,
  plotScalelessMarkSchema,
  type PlotCalendarMark,
  type PlotMark,
  type PlotMarkData,
  type PlotOptions,
  type PlotScalelessMark,
} from './plot_mark.ts';

/**
 * `@block/plot` — the redesigned plot authored surface (temporary name; will
 * replace `@block/plot`). A single mark is a self-contained {@link PlotMark}
 * (data + channels + its own scales); `multi` overlays several mark types that
 * share one set of scales.
 */

/**
 * A `multi` plot. Its data block (`from` / `where` / `order_by` / `limit`) is
 * shared by every mark as a default, each overridable per mark. When the plot
 * supplies a `from`, the marks may omit their own; otherwise each mark must
 * resolve its own `from` (see {@link multiFromRequirement}).
 */
interface PlotMultiPlot extends PlotMarkData, PlotOptions, VizProps, PlotAnnotationsField {
  scales?: PlotScales;
  marks: PlotScalelessMark[];
  /** Authored empty state, replacing the default "No data". See {@link VizEmpty}. */
  empty?: VizEmpty;
  /** Stable, view-unique node id for inspecting this plot by name. */
  id?: string;
}

/**
 * When the plot has no shared `from`, each mark must resolve its own (unless all
 * its channels are constant). When a shared `from` is present, the marks inherit
 * it, so their own `from` becomes optional.
 */
// `Schema<unknown>` (a pure constraint) so the `allOf` it joins resolves to the
// object half, keeping `ts.exact` on the composed schema below.
const multiFromRequirement = ts.ifThenElse(
  ts.object({ from: ts.any() }, { required: ['from'] }),
  ts.object({}),
  ts.object({ marks: ts.array(markChannelsRequireFrom) }),
) as Schema<unknown>;

// The conditional members are `Schema<unknown>`, so the `allOf` / `oneOf`
// resolve to exactly the object / union half — `ts.exact` then enforces the
// declared type and skips inferring the composed shape.
const plotMultiPlotSchema = ts.exact<PlotMultiPlot>()(
  blocksDocument.def(
    'PlotMultiPlot',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            ...plotMarkDataFields,
            ...plotOptionsFields,
            ...plotAnnotationsSchemaFields,
            scales: ts.lazy(() => plotScalesSchema),
            marks: ts.array(plotScalelessMarkSchema),
            empty: ts.lazy(() => vizEmptySchema),
          },
          { required: ['marks'] },
        ),
        multiFromRequirement,
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

const blockPlotMultiSchema = blocksDocument.def(
  'BlockPlotMulti',
  ts.object({ multi: plotMultiPlotSchema }, { required: ['multi'], additionalProperties: false }),
);

export type BlockPlotInput = PlotMark | PlotCalendarMark | { multi: PlotMultiPlot };

// One flat tagged union over every variant, so an unknown key is reported against
// the key itself rather than as a "matches no branch" per branch. `multi` carries
// no channels, so `markChannelsRequireFrom` is a no-op on it and stays a single
// outer constraint rather than being repeated into all ten mark bodies.
const blockPlotInputSchema = ts.exact<BlockPlotInput>()(
  blocksDocument.def(
    'BlockPlotInput',
    ts.allOf([
      ts.taggedUnion([...plotMarkVariantSchemas, plotCalendarMarkSchema, blockPlotMultiSchema]),
      markChannelsRequireFrom,
    ]),
  ),
);

export type BlockPlot = {
  '@block/plot': BlockPlotInput;
};

export const blockPlotSchema = ts.exact<BlockPlot>()(
  blocksDocument.def('BlockPlot', ts.robject({ '@block/plot': blockPlotInputSchema })),
);
