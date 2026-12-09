import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import { queryValueExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import { atMostOneOf, ts, type Schema } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  expressibleDataTableSchema,
  type Expressible,
  type ExpressibleDataTable,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  chartPaletteAliasesSchema,
  paletteAliasTargetRequirements,
  type ChartPaletteAliases,
} from '../../blocks/plot/chart_palettes.ts';
import type { BackgroundColor } from '../../blocks/constants.ts';
import { backgroundColorSchema } from '../../blocks/constants.ts';
import {
  colorBinningSchema,
  colorScaleBinTypeSchema,
  colorScaleFields,
  type ColorBinning,
  type ColorScaleBinType,
  type ColorScaleFields,
} from '../../blocks/color_scale/color_scale_options.ts';

/** Defers schema access until validation to avoid the constants/expressible import cycle. */
const backgroundColor = ts.lazy(() => backgroundColorSchema);

/**
 * Chart palettes whose entries have a clean `BackgroundColor` tone equivalent.
 * Every entry in each palette maps to one of `default | muted | info | success
 * | warning | error | inverted` — so `@expr/color` can emit a tone string per
 * row. `signal` and `cache` are omitted because they carry chart-specific
 * colors (metrics is a purple with no tone name; shared / memory have their
 * own hues) that no tone approximates.
 */
const TONE_PALETTES = ['outcome', 'severity', 'http_status', 'annotation_severity'] as const;

export type TonePaletteName = (typeof TONE_PALETTES)[number];

/**
 * `palette` arm of the `color` mapping: name a chart palette whose entries map
 * to `BackgroundColor` tones. The short form is the palette name. The long form
 * can set `unknown`, the tone for an unrecognized value (default `'default'`,
 * with no tint), and `aliases`, data values mapped to palette entries
 * (`{ "resolved": "ok" }`).
 */
export type ExprColorPalette =
  | TonePaletteName
  | { name: TonePaletteName; unknown?: BackgroundColor; aliases?: ChartPaletteAliases };

const tonePaletteNameSchema = ts.exact<TonePaletteName>()(
  blocksDocument.def('TonePaletteName', ts.string([...TONE_PALETTES])),
);

const exprColorPaletteSchema = ts.exact<ExprColorPalette>()(
  blocksDocument.def(
    'ExprColorPalette',
    ts.oneOf([
      tonePaletteNameSchema,
      ts.allOf([
        ts.object(
          {
            name: tonePaletteNameSchema,
            unknown: backgroundColor,
            aliases: chartPaletteAliasesSchema,
          },
          { required: ['name'], additionalProperties: false },
        ),
        ...paletteAliasTargetRequirements('name', TONE_PALETTES),
      ]),
    ]),
  ),
);

/**
 * Ordered tone ramps a `scale` steps through, from the low end of the scale to
 * the high end. The Chakra tone set has no graded ramp of one hue, so a scale
 * steps across tones instead:
 *
 * - `alert`: `default → warning → error`, for measures where only high values
 *   need attention (no tint while the value is healthy).
 * - `health`: `success → warning → error`, for measures where a healthy value
 *   should read as positive.
 */
export const TONE_SCHEMES = {
  alert: ['default', 'warning', 'error'],
  health: ['success', 'warning', 'error'],
} as const satisfies Record<string, readonly BackgroundColor[]>;

type ToneSchemeName = keyof typeof TONE_SCHEMES;

const toneSchemeNameSchema = ts.exact<ToneSchemeName>()(
  blocksDocument.def('ToneSchemeName', ts.string(Object.keys(TONE_SCHEMES) as ToneSchemeName[])),
);

/**
 * `scale` arm of the `color` mapping: bucket a numeric value into tones. It uses
 * the colour-scale fields and binned families `@block/plot` uses, over tones
 * instead of CSS colours:
 *
 * - `type: "threshold"` reads `domain` as ascending boundaries: *n* boundaries
 *   give *n + 1* steps, and a value equal to a boundary lands in the step above
 *   it.
 * - `type: "quantize"` splits `domain` (`[min, max]`, or the column's extent
 *   when omitted) into equal-width steps. Values outside the domain take the
 *   first or last tone.
 * - `type: "quantile"` splits the rows into equal-count steps by rank; rows with
 *   equal values share a step. It takes no `domain`.
 *
 * `quantize` / `quantile` take one step per tone, or a count through the
 * `{ "quantize": { "n": … } }` form. `scheme` names a tone ramp from
 * {@link TONE_SCHEMES} (default `alert`), sampled evenly to the step count;
 * `range` lists one tone per step instead. `reverse` flips the order, and
 * `unknown` is the tone for a null value (default `'default'`). `domain` accepts
 * an expression, so the boundaries can follow a setting or page state.
 */
export interface ExprColorScale extends ColorScaleFields<
  ToneSchemeName,
  BackgroundColor[],
  BackgroundColor,
  Expressible<number[]>
> {
  type: ColorScaleBinType | ColorBinning;
}

/** A scale `type` in either its bare or its `{ family: { n } }` form. */
function scaleTypeSchema(family: 'quantize' | 'quantile'): Schema {
  return ts.oneOf([ts.string(family), ts.robject({ [family]: ts.any() })]);
}

// The conditional members are `Schema<unknown>`, so the `allOf` resolves to the
// object half and `ts.exact` checks the declared type.
const scaleDomainRequirements = [
  ts.ifThenElse(
    ts.object({ type: ts.string('threshold') }, { required: ['type'] }),
    ts.object({ domain: ts.any() }, { required: ['domain'] }),
    ts.object({}),
  ) as Schema<unknown>,
  ts.ifThenElse(
    ts.object({ type: scaleTypeSchema('quantize') }, { required: ['type'] }),
    ts.object({
      domain: ts.ifThenElse(ts.array(ts.any()), ts.tuple([ts.number(), ts.number()]), ts.any()),
    }),
    ts.object({}),
  ) as Schema<unknown>,
  ts.ifThenElse(
    ts.object({ type: scaleTypeSchema('quantile') }, { required: ['type'] }),
    ts.object({}, { not: ts.object({ domain: ts.any() }, { required: ['domain'] }) }),
    ts.object({}),
  ) as Schema<unknown>,
];

const exprColorScaleSchema = ts.exact<ExprColorScale>()(
  blocksDocument.def(
    'ExprColorScale',
    ts.allOf([
      ts.object(
        {
          type: ts.oneOf([colorScaleBinTypeSchema, colorBinningSchema]),
          ...colorScaleFields({
            scheme: toneSchemeNameSchema,
            range: ts.array(backgroundColor, { minItems: 1 }),
            unknown: backgroundColor,
            domain: asExpressibleSchema(
              'ExprColorScaleDomain',
              ts.array(ts.number(), { minItems: 1 }),
            ),
          }),
        },
        {
          required: ['type'],
          additionalProperties: false,
          ...atMostOneOf(['scheme', 'range']),
        },
      ),
      ...scaleDomainRequirements,
    ]),
  ),
);

/**
 * External-variant mapping: `palette` maps named values to tones, `scale`
 * buckets a numeric value into tones.
 */
export type ExprColorMapping = { palette: ExprColorPalette } | { scale: ExprColorScale };

const exprColorMappingSchema = ts.exact<ExprColorMapping>()(
  blocksDocument.def(
    'ExprColorMapping',
    ts.taggedUnion([
      ts.robject({ palette: exprColorPaletteSchema }, { additionalProperties: false }),
      ts.robject({ scale: exprColorScaleSchema }, { additionalProperties: false }),
    ]),
  ),
);

/**
 * Authored props of `@expr/color`. Reads a source table (via `from`), computes
 * the per-row `value` as SQL text, maps it to a tone through `color`, and
 * appends the tone as a new column named by `as` (default `color`). Every
 * source column passes through unchanged.
 */
interface ExprColorInputProps {
  /**
   * The value each row maps through. A bare column name (`"Outcome"`) reads
   * that column; a SQL fragment (`"lower(SeverityText)"`) is computed inside
   * the wrap query, so a value that arrives in mixed case or an aliased form
   * can be normalised before the lookup runs. Spliced verbatim into the
   * `multiIf(…)` branches the compiler emits, so it must be resolvable SQL
   * at compile time (not an expression).
   */
  value: QueryValueExpressionText;
  /** How to map a value to a tone: a named `palette` or a numeric `scale`. */
  color: ExprColorMapping;
  /** Name of the appended column. Defaults to `color`. */
  as?: string;
}

const exprColorInputPropsSchema = ts.exact<ExprColorInputProps>()(
  blocksDocument.def(
    'ExprColorInputProps',
    ts.object(
      {
        value: queryValueExpressionTextSchema,
        color: exprColorMappingSchema,
        as: queryColumnIdentifierTextSchema,
      },
      { required: ['value', 'color'] },
    ),
  ),
);

export type ExprColorInput = OperableExpressionInput<ExprColorInputProps, ExpressibleDataTable>;

const exprColorInputSchema = ts.exact<ExprColorInput>()(
  blocksDocument.def(
    'ExprColorInput',
    operableExpressionInputSchema(
      exprColorInputPropsSchema,
      ts.lazy(() => expressibleDataTableSchema),
    ),
  ),
);

export type ExprColor = {
  '@expr/color': ExprColorInput;
};

export const exprColorSchema = ts.exact<ExprColor>()(
  blocksDocument.def(
    'ExprColor',
    ts.robject({
      '@expr/color': exprColorInputSchema,
    }),
  ),
);

export type ExprColorOperator = {
  '@expr/color': ExprColorInputProps | ExprColorInput;
};

export const exprColorOperatorSchema = ts.exact<ExprColorOperator>()(
  blocksDocument.def(
    'ExprColorOperator',
    ts.robject({
      '@expr/color': operatorInputSchema(exprColorInputPropsSchema, exprColorInputSchema),
    }),
  ),
);
