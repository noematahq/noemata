import { ts } from '@noemata/tinyschema';
import type { ExpressibleFormat } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleFormatSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { hierarchyColorScaleSchema, type HierarchyColorScale } from './hierarchy_color_scale.ts';

/**
 * The measure scale of a hierarchy — the summed column that sizes each cell or
 * wedge. No axis to configure, so `format` alone: cell labels, tooltips, and a
 * donut's center total.
 */
interface HierarchyValueScale {
  format?: ExpressibleFormat;
}

const hierarchyValueScaleSchema = ts.exact<HierarchyValueScale>()(
  blocksDocument.def(
    'HierarchyValueScale',
    ts.object({ format: expressibleFormatSchema }, { additionalProperties: false }),
  ),
);

/**
 * Scales for a hierarchy block (`@block/treemap` and the radial `@block/arc`),
 * mirroring `@block/plot`'s `scales`
 * bag so the authored vocabulary reads the same across chart families. A
 * hierarchy has no positional axes, so it carries only the two scales its data
 * has: `color` (the fill) and `value` (the measure).
 */
export interface HierarchyScales {
  color?: HierarchyColorScale;
  value?: HierarchyValueScale;
}

export const hierarchyScalesSchema = ts.exact<HierarchyScales>()(
  blocksDocument.def(
    'HierarchyScales',
    ts.object(
      { color: hierarchyColorScaleSchema, value: hierarchyValueScaleSchema },
      { additionalProperties: false },
    ),
  ),
);
