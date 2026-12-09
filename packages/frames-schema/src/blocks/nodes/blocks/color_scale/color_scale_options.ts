import { ts, type Schema } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Binned colour-scale family, shared by `@block/plot`, the hierarchy blocks and
 * `@expr/color`:
 *
 * - `threshold` reads `domain` as explicit boundaries (*n* boundaries →
 *   *n + 1* colours).
 * - `quantize` derives *n* equal-width buckets from the data extent.
 * - `quantile` derives *n* equal-count buckets from the data distribution
 *   (best for skewed measures — every colour stays in use).
 *
 * `quantize` / `quantile` need no `domain` and take their bucket count through
 * {@link ColorBinning}.
 */
export type ColorScaleBinType = 'threshold' | 'quantize' | 'quantile';

export const colorScaleBinTypeSchema = ts.exact<ColorScaleBinType>()(
  ts.string(['threshold', 'quantize', 'quantile']),
);

/**
 * A binning family with an explicit bucket count, in place of the bare family
 * name. `threshold` counts its own `domain`, so only `quantize` and `quantile`
 * take a count.
 */
export type ColorBinning = { quantize: { n: number } } | { quantile: { n: number } };

const colorBucketsSchema = ts.object(
  { n: ts.number() },
  { required: ['n'], additionalProperties: false },
);

export const colorBinningSchema = ts.exact<ColorBinning>()(
  blocksDocument.def(
    'ColorBinning',
    ts.taggedUnion([
      ts.robject({ quantize: colorBucketsSchema }),
      ts.robject({ quantile: colorBucketsSchema }),
    ]),
  ),
);

/**
 * Split an authored colour-scale `type` into a bare family and its bucket
 * count. A bare family name carries no count; the {@link ColorBinning} form
 * carries both.
 */
export function normalizeColorScaleType<TType extends string>(
  type: TType | ColorBinning | undefined,
): { type: TType | 'quantize' | 'quantile' | undefined; n: number | undefined } {
  if (typeof type === 'object') {
    return 'quantize' in type
      ? { type: 'quantize', n: type.quantize.n }
      : { type: 'quantile', n: type.quantile.n };
  }
  return { type, n: undefined };
}

/**
 * The colour-scale fields every consumer shares, parameterized by its colour
 * vocabulary: a chart passes CSS colours and Observable Plot scheme names,
 * `@expr/color` passes `BackgroundColor` tones and tone ramps. `domain` holds
 * the values or boundaries, `reverse` flips the colour order, and `unknown` is
 * the colour for a null value.
 */
export interface ColorScaleFields<TScheme, TRange, TUnknown, TDomain> {
  scheme?: TScheme;
  range?: TRange;
  domain?: TDomain;
  reverse?: boolean;
  unknown?: TUnknown;
}

/** {@link ColorScaleFields} as a schema map, spread into each consumer's object schema. */
export function colorScaleFields<TScheme, TRange, TUnknown, TDomain>(fields: {
  scheme: Schema<TScheme>;
  range: Schema<TRange>;
  unknown: Schema<TUnknown>;
  domain: Schema<TDomain>;
}): {
  scheme: Schema<TScheme>;
  range: Schema<TRange>;
  domain: Schema<TDomain>;
  reverse: Schema<boolean>;
  unknown: Schema<TUnknown>;
} {
  return { ...fields, reverse: ts.boolean() };
}
