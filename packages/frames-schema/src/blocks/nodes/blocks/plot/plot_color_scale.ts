import { mutuallyExclusive, ts, type DependentSchemas, type Schema } from '@noemata/tinyschema';
import type {
  ExpressibleDomain,
  ExpressibleFormat,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleDomainSchema,
  expressibleFormatSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  colorBinningSchema,
  colorScaleBinTypeSchema,
  colorScaleFields,
  type ColorBinning,
  type ColorScaleBinType,
  type ColorScaleFields,
} from '../color_scale/color_scale_options.ts';
import { chartPaletteRefSchema, type ChartPaletteRef } from './chart_palettes.ts';

/**
 * Named color scheme. Accepts any string recognized by Observable Plot (e.g.
 * 'blues', 'turbo', 'viridis').
 */
export type PlotColorScheme = string;

const plotColorSchemeSchema = ts.exact<PlotColorScheme>()(ts.string());

/**
 * Where the colour legend sits relative to the chart — a display concern the
 * colour scale owns, like the positional scales own their `axis` placement.
 */
interface PlotLegendOptions {
  position?: 'top' | 'right' | 'bottom';
}

const plotLegendOptionsSchema = ts.exact<PlotLegendOptions>()(
  blocksDocument.def(
    'PlotLegendOptions',
    ts.object({ position: ts.string(['top', 'right', 'bottom']) }, { additionalProperties: false }),
  ),
);

/**
 * A colour scale's explicit output colours: a list of CSS colours zipped with
 * `domain`, or a named semantic palette (`{ palette: "severity" }`) whose
 * entries are matched to the `domain` values by name — theme-resolved, so the
 * palette follows the design system instead of repeating hex literals.
 */
export type PlotColorRange = string[] | ChartPaletteRef;

const plotColorRangeSchema = ts.exact<PlotColorRange>()(
  blocksDocument.def('PlotColorRange', ts.oneOf([ts.array(ts.string()), chartPaletteRefSchema])),
);

/**
 * The colour-scale vocabulary every chart family shares: {@link ColorScaleFields}
 * over CSS colours and Observable Plot scheme names, plus `share` and `format`.
 * An `unknown` colour also keeps null-valued rows (e.g. the gap-filled empty
 * buckets of a heatmap), which Plot otherwise filters out, and on an explicit
 * `domain` it colours out-of-domain categories. Only `type` differs
 * between families — a plot infers the colour family from its data and authors
 * only the binning, while a hierarchy authors the family outright — so each
 * family extends this with its own `type` rather than restating the rest. The
 * two drifted apart once already (`range` lost its palette arm on the hierarchy
 * side); keeping the shared half in one place is what stops that recurring.
 */
export interface ColorScaleOptionsBase extends ColorScaleFields<
  PlotColorScheme,
  PlotColorRange,
  string,
  ExpressibleDomain
> {
  /**
   * Opt into a **shared categorical colour scale** across the charts of this
   * frame: every chart naming the same `share` key pools the distinct values it
   * colours by, and each value gets one colour by its rank in the sorted union —
   * so a model reads as the same colour in every chart, even when the charts see
   * different subsets. Applies only to a categorical colour encoding — a
   * continuous ramp has no categories to agree on — and uses the default
   * categorical ramp.
   *
   * Mutually exclusive with `range` / `domain` / `scheme`: each pins the colours
   * itself, so pairing them would silently drop the sharing. The schema rejects
   * the pair rather than letting one win invisibly.
   */
  share?: string;
  /**
   * How the measure renders where it's read out as text — a heatmap tooltip's
   * cell values. A colour-encoded measure has no axis to carry its format, so
   * without this a latency ramp reads `323.7` rather than `324ms`.
   */
  format?: ExpressibleFormat;
}

/** {@link ColorScaleOptionsBase} as a schema map, spread into each family's own object. */
export const colorScaleOptionsFields: {
  scheme: Schema<PlotColorScheme>;
  range: Schema<PlotColorRange>;
  domain: Schema<ExpressibleDomain>;
  reverse: Schema<boolean>;
  unknown: Schema<string>;
  share: Schema<string>;
  format: Schema<ExpressibleFormat>;
} = {
  ...colorScaleFields({
    scheme: plotColorSchemeSchema,
    range: plotColorRangeSchema,
    unknown: ts.string(),
    domain: expressibleDomainSchema,
  }),
  share: ts.string(),
  format: expressibleFormatSchema,
};

/**
 * The one co-presence rule of a colour scale, spread into every family's object
 * alongside {@link colorScaleOptionsFields}: `share` pins no colours itself, so
 * anything that does — an explicit `domain` / `range` (including a resolved
 * `{ palette }`) or a `scheme` — makes the shared assignment unreachable, and
 * `sharedColorScaleKey` resolves that by dropping the sharing.
 *
 * These are peer alternatives rather than an option and its parent, so there is
 * nothing to nest `share` inside; the exclusion is stated rather than made
 * unrepresentable. Splitting the scale into shared/self-authored variants would
 * express it structurally, but a two-arm `oneOf` over near-identical objects
 * reports a mistyped member as a failure of both arms, which reads worse than
 * naming the conflicting pair.
 */
export const colorScaleConstraints: DependentSchemas = mutuallyExclusive('share', [
  'domain',
  'range',
  'scheme',
]);

/**
 * Colour scale options for `@block/plot`. `scheme` / `range` (concrete
 * per-series colours zipped with `domain`, or a named semantic palette) /
 * `domain` set the colours; `legend: true | { position }` shows the legend
 * (placed), `legend: false` hides it; `reverse` flips the scale. The element
 * infers discrete swatches vs a continuous ramp from the data, so the colour
 * family isn't authored — only the binning, via `type`.
 */
export interface PlotScaleColorOptions extends ColorScaleOptionsBase {
  /**
   * Bin the measure into swatches: `threshold` reads `domain`; `quantize` /
   * `quantile` derive from data, and take an explicit bucket count through
   * their {@link ColorBinning} form.
   */
  type?: ColorScaleBinType | ColorBinning;
  legend?: boolean | PlotLegendOptions;
}

export const plotScaleColorOptionsSchema = ts.exact<PlotScaleColorOptions>()(
  blocksDocument.def(
    'PlotScaleColorOptions',
    ts.object(
      {
        ...colorScaleOptionsFields,
        type: ts.oneOf([colorScaleBinTypeSchema, colorBinningSchema]),
        legend: ts.oneOf([ts.boolean(), plotLegendOptionsSchema]),
      },
      { additionalProperties: false, ...colorScaleConstraints },
    ),
  ),
);
