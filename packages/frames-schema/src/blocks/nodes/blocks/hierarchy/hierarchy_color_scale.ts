import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { plotScaleTypeSchema, type PlotScaleType } from '../plot/plot_scale.ts';
import { colorBinningSchema, type ColorBinning } from '../color_scale/color_scale_options.ts';
import {
  colorScaleOptionsFields,
  colorScaleConstraints,
  type ColorScaleOptionsBase,
} from '../plot/plot_color_scale.ts';

/**
 * Colour scale for a hierarchy block (treemap / arc / sunburst) and
 * `@block/waffle`. Carries the shared {@link ColorScaleOptionsBase} vocabulary;
 * only `type` differs from a plot's. Unlike a plot's colour scale — where the
 * family is inferred from the data and only the binning is authored — a
 * hierarchy authors the family explicitly: `categorical` group colours, a
 * `linear` ramp over a measure, or a binned `threshold` / `quantile`. So `type`
 * spans the full {@link PlotScaleType}. Positional-axis options (`ticks`,
 * `interval`, `gap`, `axis`, …) don't apply to a colour scale.
 */
export interface HierarchyColorScale extends ColorScaleOptionsBase {
  type?: PlotScaleType | ColorBinning;
}

export const hierarchyColorScaleSchema = ts.exact<HierarchyColorScale>()(
  blocksDocument.def(
    'HierarchyColorScale',
    ts.object(
      { ...colorScaleOptionsFields, type: ts.oneOf([plotScaleTypeSchema, colorBinningSchema]) },
      { additionalProperties: false, ...colorScaleConstraints },
    ),
  ),
);

/**
 * A {@link HierarchyColorScale} as the renderer receives it. Two authored forms
 * have been lowered: `range` is always concrete colours, because a `{ palette }`
 * reference has been resolved against the domain, and `type` is always a bare
 * family, because a binning form has been split into `type` + `n` (both in
 * `useSharedChannelColorScale`). Element inputs carry this, not the authored
 * type — the render path spreads it straight into `Plot.scale({ color })`,
 * which knows neither a palette name nor a nested family.
 */
export interface ResolvedHierarchyColorScale extends Omit<
  HierarchyColorScale,
  'range' | 'type' | 'domain'
> {
  range?: string[];
  type?: PlotScaleType;
  /** The authored `domain`, resolved to its literal — the renderer has no compiler. */
  domain?: (string | number)[];
  /** Bucket count, lowered from the authored `type`'s binning form. */
  n?: number;
}
