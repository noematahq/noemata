import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { markSeriesColumn } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_series_column.ts';
import {
  GRID_MARK_TYPES,
  STACKING_MARK_TYPES,
  type ElementMarkType,
} from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { timeContextOf } from '@noemata/frames/shared/time/time_context.ts';
import type { Table } from '@noemata/table/table.ts';
import { channelLiteral } from './to_plot_mark.ts';

/** Mark types drawn across their whole bucket rather than at its start. */
const BUCKET_WIDE_MARK_TYPES: ReadonlySet<ElementMarkType> = new Set([
  'rect',
  'rectX',
  'rectY',
  'barX',
  'barY',
]);

/**
 * The {@link SampleReach} of a mark's samples, or `undefined` for a table with
 * no bucket grid behind them.
 */
function sampleReach(table: Table, type: ElementMarkType): SampleReach | undefined {
  const buckets = timeContextOf(table)?.buckets;
  if (buckets === undefined) {
    return undefined;
  }
  const width = intervalToMs(buckets.interval);
  return BUCKET_WIDE_MARK_TYPES.has(type)
    ? { before: 0, after: width }
    : { before: width / 2, after: width / 2 };
}

/** Extract a literal string value from a channel option if present. */
function extractLiteralColor(value: unknown): string | undefined {
  const literal = channelLiteral(value);
  return typeof literal === 'string' ? literal : undefined;
}

/** The column a channel names, or `undefined` for a constant or an unbound one. */
function channelColumn(channel: unknown): string | undefined {
  return typeof channel === 'string' ? channel : undefined;
}

/**
 * How far from a sample a cursor still reads it, in ms.
 *
 * A sample stands for the bucket it was measured in, so hovering a bucket the
 * query returned no row for must read as no reading rather than snapping to the
 * neighbour that happens to be nearest. A bucket-wide mark (a bar, a rect) is
 * read anywhere across its own bucket; a point-like one (a line, an area, a dot)
 * up to half a bucket either side, which is where the next sample takes over.
 *
 * `undefined` for an unbucketed source, where the samples are the only instants
 * there are and the nearest one is the answer at any distance.
 */
interface SampleReach {
  before: number;
  after: number;
}

/** A single (time, value) point of a series, time in unix ms. */
export interface PlotSeriesSample {
  time: number;
  value: number;
}

/** One value series a crosshair tooltip can read at a hovered time. */
export interface PlotSeries {
  /** Series identity — the legend label (category value, mark label, or value column). */
  key: string;
  /** Resolved CSS colour, or `''` when none is known. */
  color: string;
  /** Samples sorted ascending by time; only finite (time, value) pairs. */
  samples: PlotSeriesSample[];
  /**
   * Whether this series is part of a stack (a stacking mark split into ≥2
   * series). Its raw `value` is not its rendered y position, so the overlay
   * shows its value but no dot, and won't treat it as the pointer-nearest.
   */
  stacked: boolean;
  /** How far a cursor may sit from a sample and still read it. See {@link SampleReach}. */
  reach?: SampleReach;
  /**
   * The `fy` value the series is drawn in, as the column holds it, so the
   * overlay can offset its samples by that facet's band. Absent on an
   * unfaceted mark.
   */
  facet?: unknown;
}

function toMs(value: unknown): number {
  if (value == null) {
    return NaN;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    // Coerce a date string the same way Plot's temporal scale does
    // (`new Date(string)`), so a literal `@expr/data_table` ISO timestamp lands
    // on the right instant — and a year like "2024" reads as a date, not as
    // 2024 ms. Unparseable → NaN, so the sample is dropped.
    return Date.parse(value);
  }
  return Number(value);
}

function toNumber(value: unknown): number {
  if (value == null) {
    return NaN;
  }
  return typeof value === 'number' ? value : Number(value);
}

function sortByTime(samples: PlotSeriesSample[]): PlotSeriesSample[] {
  return samples.sort((a, b) => a.time - b.time);
}

/**
 * Extract per-series (time, value) samples from a plot's marks for the
 * crosshair tooltip. Only marks with a string `x` (time) and string `y`
 * (value) channel contribute; a categorical `fill`/`stroke` column splits
 * one mark's rows into one series per distinct category (this also covers
 * the reducer's `__series_label` promotion of a per-mark `label`). Samples
 * are sorted ascending by time so the overlay can binary-search the nearest.
 *
 * A mark faceted on `fy` splits again per facet value: one series per
 * (category × facet), keyed by the facet value alone when the mark has no
 * category column (a row per service, say) and by both otherwise.
 *
 * `colorForLabel` resolves a series key to the same colour Plot drew, sourced
 * so swatches match the marks.
 */
export function extractPlotSeries(
  marks: MarkWithDataTable[],
  colorForLabel: (label: string) => string | undefined,
): PlotSeries[] {
  const series: PlotSeries[] = [];

  for (const { mark, table } of marks) {
    const { type, value } = fromExternalVariant(mark);
    const opts = value as Record<string, unknown>;

    // A grid mark has no value series: its y is a band (a bucket, a category)
    // and its measure is on `fill` — reading it as one would split the cells
    // into a series per measure value and report the band as their value. It
    // gets its own accessor ({@link extractHeatmapGrid}).
    if (GRID_MARK_TYPES.has(type as ElementMarkType)) {
      continue;
    }

    // `x1` / `y1` rather than `x` / `y` on a rect drawn between explicit edges
    // — a bucket whose width the over-time rewrite could not express as a
    // number. Its start is the instant the series is read at, as `x` is
    // elsewhere.
    const xCol = channelColumn(opts.x ?? opts.x1);
    const yCol = channelColumn(opts.y ?? opts.y1);
    if (!xCol || !yCol) {
      continue;
    }

    // Read only the channels drawn. `toColumns()` materializes every column,
    // and each extra `Utf8` one is a per-value JS string build — measured at
    // 3.4x the cost of reading three channels on a 10-column, 20k-row span
    // table (11.11 ms against 3.32 ms). Numeric columns are far cheaper to
    // over-read, so the penalty scales with how many strings the result
    // carries rather than with its column count.
    const times = table.tryGetChild(xCol)?.toArray();
    const values = table.tryGetChild(yCol)?.toArray();
    if (!times || !values) {
      continue;
    }

    const reach = sampleReach(table, type as ElementMarkType);
    const categoryCol = markSeriesColumn(mark);
    const categories = categoryCol ? table.tryGetChild(categoryCol)?.toArray() : undefined;
    const facetCol = channelColumn(opts.fy);
    const facets = facetCol ? table.tryGetChild(facetCol)?.toArray() : undefined;

    if (categories || facets) {
      const groups = new Map<
        string,
        { category: string | undefined; facet: unknown; samples: PlotSeriesSample[] }
      >();
      for (let i = 0; i < times.length; i++) {
        const time = toMs(times[i]);
        const value = toNumber(values[i]);
        const category = categories?.[i];
        const facet = facets?.[i];
        if (
          (categories && category == null) ||
          (facets && facet == null) ||
          !Number.isFinite(time) ||
          !Number.isFinite(value)
        ) {
          continue;
        }
        const categoryKey = categories ? String(category) : undefined;
        const groupKey = `${categoryKey ?? ''}\u0000${facets ? String(facet) : ''}`;
        const group = groups.get(groupKey);
        if (group) {
          group.samples.push({ time, value });
        } else {
          groups.set(groupKey, { category: categoryKey, facet, samples: [{ time, value }] });
        }
      }
      // A stacking mark split into ≥2 series within one facet is genuinely
      // stacked; one series is just a single band from the baseline, so its raw
      // value still maps. Facets do not stack on each other.
      const categoriesPerFacet = new Map<string, number>();
      for (const { facet } of groups.values()) {
        const facetKey = String(facet);
        categoriesPerFacet.set(facetKey, (categoriesPerFacet.get(facetKey) ?? 0) + 1);
      }
      for (const { category, facet, samples } of groups.values()) {
        const stacked =
          STACKING_MARK_TYPES.has(type as ElementMarkType) &&
          (categoriesPerFacet.get(String(facet)) ?? 0) >= 2;
        const key =
          category === undefined
            ? String(facet)
            : facets
              ? `${String(facet)} · ${category}`
              : category;
        const colorKey = category ?? String(facet);
        series.push({
          key,
          color: colorForLabel(colorKey) ?? '',
          samples: sortByTime(samples),
          stacked,
          ...(reach !== undefined && { reach }),
          ...(facets && { facet }),
        });
      }
      continue;
    }

    const samples: PlotSeriesSample[] = [];
    for (let i = 0; i < times.length; i++) {
      const time = toMs(times[i]);
      const value = toNumber(values[i]);
      if (Number.isFinite(time) && Number.isFinite(value)) {
        samples.push({ time, value });
      }
    }

    const label = typeof opts.label === 'string' ? opts.label : yCol;
    const color =
      extractLiteralColor(opts.stroke) ??
      extractLiteralColor(opts.fill) ??
      colorForLabel(label) ??
      '';
    // A single series (no category split) renders from the baseline, so its
    // raw value maps to its rendered position — not stacked.
    series.push({
      key: label,
      color,
      samples: sortByTime(samples),
      stacked: false,
      ...(reach !== undefined && { reach }),
    });
  }

  return series;
}

/**
 * Index of the sample the cursor reads at `time`, or `-1` when no sample
 * answers for it.
 *
 * A sample owns the cursor when the cursor falls inside its reach window —
 * NOT when it is merely the nearest sample. The distinction matters for a
 * bucket-wide mark, whose reach is asymmetric (`{before: 0, after: width}`):
 * a cursor in the second half of a bucket sits nearer to the NEXT bucket's
 * start, which rejects it, while the owning bucket's sample contains it. Only
 * the samples on either side of the cursor can contain it, so both are
 * tested; when both do (symmetric reach at a midpoint), the nearer wins.
 *
 * A series with no {@link SampleReach} — an unbucketed source — reads its
 * nearest sample at any distance, but only inside the sampled range: outside
 * it the series has no value, which is distinct from a real 0 within range.
 */
export function readSampleIndex(series: PlotSeries, time: number): number {
  const { samples, reach } = series;
  if (samples.length === 0) {
    return -1;
  }
  if (reach === undefined) {
    if (time < samples[0].time || time > samples[samples.length - 1].time) {
      return -1;
    }
    return nearestSampleIndex(samples, time);
  }
  const ceil = firstAtOrAfter(samples, time);
  let readIndex = -1;
  let readDistance = Infinity;
  for (const index of [ceil - 1, ceil]) {
    if (index < 0 || index >= samples.length) {
      continue;
    }
    const sample = samples[index];
    if (time < sample.time - reach.before || time > sample.time + reach.after) {
      continue;
    }
    const distance = Math.abs(sample.time - time);
    if (distance < readDistance) {
      readIndex = index;
      readDistance = distance;
    }
  }
  return readIndex;
}

/**
 * Index of the first sample whose time is `>= time`; `samples.length` when
 * every sample is earlier. `samples` must be sorted ascending by time.
 */
function firstAtOrAfter(samples: PlotSeriesSample[], time: number): number {
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].time < time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Index of the sample whose time is nearest `target`. `samples` must be
 * sorted ascending by time. Returns `-1` for an empty series.
 */
export function nearestSampleIndex(samples: PlotSeriesSample[], target: number): number {
  if (samples.length === 0) {
    return -1;
  }
  let lo = 0;
  let hi = samples.length - 1;
  if (target <= samples[lo].time) {
    return lo;
  }
  if (target >= samples[hi].time) {
    return hi;
  }
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = samples[mid].time;
    if (t === target) {
      return mid;
    }
    if (t < target) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // `lo` is the first sample after `target`; `hi` is the one before it.
  return target - samples[hi].time <= samples[lo].time - target ? hi : lo;
}
