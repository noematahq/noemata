import {
  queryColumnIdentifierTextSchema,
  type QueryColumnIdentifierText,
} from '@noemata/sql/query_fragment.ts';
import { ts, type Definition } from '@noemata/tinyschema';
import type {
  ExpressibleBoolean,
  ExpressibleDataTable,
  ExpressibleFormat,
  ExpressibleScalar,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleBooleanSchema,
  expressibleDataTableSchema,
  expressibleFormatSchema,
  expressibleScalarSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  densifyFillValueSchema,
  type DensifyFillValue,
} from '../../expressions/densify/densify_schema.ts';
import type { ExpressibleTextColor } from '../constants.ts';
import { expressibleTextColorSchema } from '../constants.ts';
import type { PanelTitle, VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';

/**
 * The shape a sparkline draws in. Its background repeats the same shape, muted:
 * overlaid on the foreground for `line` / `area`, and — for `bar`, where two
 * series at the same x would occlude each other — grouped beside it, one pair
 * of bars per bucket.
 */
export type BlockStatMark = 'line' | 'area' | 'bar';

const blockStatMarkSchema = ts.exact<BlockStatMark>()(
  blocksDocument.def('BlockStatMark', ts.string(['line', 'area', 'bar'])),
);

interface BlockStatSeries {
  /** Table holding the sparkline. Defaults to the block's `from`. */
  from?: ExpressibleDataTable;
  /** Column on the x axis. Defaults to the source's own time axis. */
  x?: QueryColumnIdentifierText;
  /**
   * Column holding the series value. Defaults to the block's `value` when
   * that names a column; otherwise the sole non-system column is inferred.
   */
  value?: QueryColumnIdentifierText;
  /** Defaults to `line`. */
  mark?: BlockStatMark;
  /**
   * Column used to group the series. Bars and areas stack by value; lines draw
   * one line per value. Set `value` when the source has multiple data columns.
   */
  color?: QueryColumnIdentifierText;
  /**
   * The value an empty time bucket takes, overriding the default for the mark:
   * `0` for `area` and `bar`, `null` — drawn as a break — for `line`. Reach for
   * `null` on a level (a queue depth, a memory reading), where a bucket with no
   * sample was not measured at zero.
   */
  fill?: DensifyFillValue;
}

/**
 * How the sparkline is drawn, or `false` to suppress it — for a metric whose
 * paired-query column carries a series but which should read as a bare number.
 */
type BlockStatSeriesInput = BlockStatSeries | false;

const statSeriesSchema = ts.exact<BlockStatSeriesInput>()(
  blocksDocument.def(
    'BlockStatSeries',
    ts.oneOf([
      ts.object(
        {
          from: expressibleDataTableSchema,
          x: queryColumnIdentifierTextSchema,
          value: queryColumnIdentifierTextSchema,
          mark: blockStatMarkSchema,
          color: queryColumnIdentifierTextSchema,
          fill: densifyFillValueSchema,
        },
        { additionalProperties: false },
      ),
      ts.boolean(false),
    ]),
  ),
);

export type BlockStatPolarity = 'positive' | 'negative' | 'neutral';

const blockStatPolaritySchema = ts.exact<BlockStatPolarity>()(
  blocksDocument.def('BlockStatPolarity', ts.string(['positive', 'negative', 'neutral'])),
);

export type BlockStatDelta = 'relative' | 'absolute';

const blockStatDeltaSchema = ts.exact<BlockStatDelta>()(
  blocksDocument.def('BlockStatDelta', ts.string(['relative', 'absolute'])),
);

/**
 * A stat's value: a column name in the block's `from`, or — with no `from` —
 * the value itself (a literal, or an expression resolving to one). The two
 * spellings are the same JSON type, so `from` is what decides which it is;
 * the precedent is a `@block/plot` channel, read as a column or as SQL
 * depending on what `from` resolved to.
 */
type BlockStatValue = QueryColumnIdentifierText | ExpressibleScalar;

const blockStatValueSchema = ts.exact<BlockStatValue>()(
  blocksDocument.def(
    'BlockStatValue',
    // `anyOf`, not `oneOf`: a bare string satisfies both arms, and which one
    // it means is `from`'s business, not the validator's.
    ts.anyOf([queryColumnIdentifierTextSchema, expressibleScalarSchema]),
  ),
);

export interface BlockStatInput extends VizProps {
  /**
   * The metric's label, rendered as the panel header. Narrows
   * {@link PanelProps}'s `title` to required.
   */
  title: PanelTitle;
  format?: ExpressibleFormat;
  /**
   * Table holding `value`, and the default table for `series`. Omitted ⇒
   * `value` carries the reading itself rather than naming a column.
   */
  from?: ExpressibleDataTable;
  /** See {@link BlockStatValue}. */
  value: BlockStatValue;
  /**
   * Draw the stat denser, for several readings in one card: the title as a
   * small muted label close above the value, a tighter delta line, and the
   * sparkline as a fixed-height strip. On an elevated surface (inside a card)
   * the stat also drops its padding. Defaults to `false`.
   */
  compact?: ExpressibleBoolean;
  /**
   * Semantic tone for the main value text. An expression (e.g. an
   * `@expr/case` over a computed threshold field) yields conditional
   * formatting; a literal tone applies unconditionally.
   */
  color?: ExpressibleTextColor;
  /**
   * The sparkline. Over a bucketed paired query a stat draws one from the
   * metric's own column by default; author `false` to suppress it, or an object
   * to tune the mark or read from a separate table. See {@link BlockStatSeriesInput}.
   */
  series?: BlockStatSeriesInput;
  /**
   * Which direction is good, once a background exists: `positive` (up, the
   * default), `negative` (down — error rates, latencies), or `neutral`.
   */
  polarity?: BlockStatPolarity;
  /** How the difference reads. Defaults to `relative`. */
  delta?: BlockStatDelta;
  /**
   * Free-text caption on the line under the value, after the delta when there
   * is one (e.g. "vs last week", or "summed over every live process" for a
   * stat with no background). A pair doesn't record what its background
   * means — whoever declared it knows — so the caption is authored here.
   */
  label?: ExpressibleString;
  /**
   * Authored empty state — a one-line reason (and optional CTA block)
   * replacing the default "—" placeholder when the value resolves to
   * nothing (null, or a non-finite aggregate). See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

const blockStatInputSchema: Definition<BlockStatInput> = blocksDocument.def(
  'BlockStatInput',
  ts.allOf(
    [
      vizPropsSchema,
      ts.robject({ title: blockTextInputSchema }),
      ts.robject({ value: blockStatValueSchema }),
      ts.object({
        from: expressibleDataTableSchema,
        compact: expressibleBooleanSchema,
        color: expressibleTextColorSchema,
        series: statSeriesSchema,
        format: expressibleFormatSchema,
        polarity: blockStatPolaritySchema,
        delta: blockStatDeltaSchema,
        label: expressibleStringSchema,
        empty: ts.lazy(() => vizEmptySchema),
      }),
    ],
    { unevaluatedProperties: false },
  ),
);

export type BlockStat = {
  '@block/stat': BlockStatInput;
};

export const blockStatSchema = ts.exact<BlockStat>()(
  blocksDocument.def(
    'BlockStat',
    ts.robject({
      '@block/stat': blockStatInputSchema,
    }),
  ),
);
