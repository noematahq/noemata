import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { ElementMarkType } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import type { Table } from '@noemata/table/table.ts';
import { channelLiteral } from './to_plot_mark.ts';

/**
 * Reads a horizontal bar mark back as the bars Plot draws for it: one entry per
 * band, carrying the stack its rows form. Both consumers of a bar's geometry
 * read this — `bar_band_labels.ts` places one label at each band's end, and
 * `bar_hit_test.ts` resolves the pointer to a band and a segment — so the rows
 * are summed and stacked once, in a single pass over the data.
 */

/** The element mark this reads: a horizontal bar, banded on `y`. */
const BAR_ELEMENT: ElementMarkType = 'barX';

/** One row of a band's bar — a segment of its stack. */
export interface BarSegment {
  /** The `fill` channel's value — a category, not a colour; `null` with no colour column. */
  fill: unknown;
  value: number;
  /**
   * The segment's extent on the value axis, as Plot's stack lays it out:
   * positives accumulate up from the origin, negatives down, each in data order.
   */
  start: number;
  end: number;
}

/** One band's bar. */
export interface BarBand {
  band: string | number;
  fx?: string | number;
  fy?: string | number;
  /** The rows drawn for this band, in stacking (data) order. */
  segments: BarSegment[];
  /** The band's net total — where a single-signed bar ends on the value axis. */
  total: number;
  /** The band as text, through the axis's format. */
  text: string;
}

/** The bands one horizontal bar mark draws, plus the constants the mark itself carries. */
export interface MarkBarBands {
  bands: BarBand[];
  /** The mark's own constant fill (`{ literal }`), for bars with no colour channel. */
  constantFill: string | null;
  /** The column the value axis is bound to — what that axis titles itself after. */
  valueColumn: string;
  /** The column splitting a band into segments, or `null` for a plain bar. */
  fillColumn: string | null;
}

/**
 * A band's identity within its chart. Facet values join the key, so a grouped or
 * small-multiple bar keeps each facet's own band distinct.
 */
export function barBandKey(fx: unknown, fy: unknown, band: unknown): string {
  return [fx, fy, band].map(String).join('\u0000');
}

/** The fill category of a band's outermost segment — the colour its end renders as. */
export function outerFillOf(band: BarBand): unknown {
  return band.segments[band.segments.length - 1]?.fill ?? null;
}

function markParts(entry: MarkWithDataTable): {
  type: ElementMarkType;
  props: Record<string, unknown>;
} {
  const { type, value } = fromExternalVariant(entry.mark) as {
    type: ElementMarkType;
    value: Record<string, unknown>;
  };
  return { type, props: value };
}

/** A channel bound to a column of `table`, or `undefined` for a constant / unbound one. */
function boundColumn(channel: unknown, table: Table): string | undefined {
  return typeof channel === 'string' && table.hasColumn(channel) ? channel : undefined;
}

/**
 * Stack each band's rows into the bar Plot draws for it: bars repeating a band
 * stack implicitly, so the stack ends at their sum, and a lone row sums to
 * itself. Positive and negative values accumulate away from the origin
 * separately, which is what Plot's own stack transform does.
 */
function stackBands(
  table: Table,
  columns: {
    band: string;
    value: string;
    fill: string | undefined;
    fx: string | undefined;
    fy: string | undefined;
  },
  formatBand: (band: unknown) => string,
): BarBand[] {
  const column = (name: string | undefined) =>
    name === undefined ? undefined : table.getChild(name).toArray();
  const bands = table.getChild(columns.band).toArray();
  const values = table.getChild(columns.value).toArray();
  const fills = column(columns.fill);
  const fxs = column(columns.fx);
  const fys = column(columns.fy);

  const byKey = new Map<string, { band: BarBand; up: number; down: number }>();
  for (let index = 0; index < table.numRows; index += 1) {
    const band = bands[index];
    const value = values[index];
    // `typeof` is what narrows `value` for the sum; the finite check drops NaNs.
    if (
      band === null ||
      band === undefined ||
      typeof value !== 'number' ||
      !Number.isFinite(value)
    ) {
      continue;
    }
    const fx = fxs?.[index] as string | number | undefined;
    const fy = fys?.[index] as string | number | undefined;
    const key = barBandKey(fx, fy, band);
    let entry = byKey.get(key);
    if (entry === undefined) {
      entry = {
        band: {
          band: band as string | number,
          ...(fxs !== undefined && { fx }),
          ...(fys !== undefined && { fy }),
          segments: [],
          total: 0,
          text: formatBand(band),
        },
        up: 0,
        down: 0,
      };
      byKey.set(key, entry);
    }
    const start = value < 0 ? entry.down : entry.up;
    const end = start + value;
    if (value < 0) {
      entry.down = end;
    } else {
      entry.up = end;
    }
    entry.band.segments.push({ fill: fills?.[index] ?? null, value, start, end });
    entry.band.total += value;
  }
  return [...byKey.values()].map((entry) => entry.band);
}

/**
 * The bands one horizontal bar mark draws, or `null` for a mark that isn't one,
 * or that binds either of its axes to something other than a column of its own
 * table — a constant bar has no bands to read.
 */
export function barBandsFor(
  entry: MarkWithDataTable,
  formatBand: (band: unknown) => string,
): MarkBarBands | null {
  const { type, props } = markParts(entry);
  const { table } = entry;
  if (type !== BAR_ELEMENT) {
    return null;
  }
  const band = boundColumn(props.y, table);
  const value = boundColumn(props.x, table);
  if (band === undefined || value === undefined) {
    return null;
  }
  const fill = boundColumn(props.fill, table);
  const literal = channelLiteral(props.fill);
  return {
    bands: stackBands(
      table,
      { band, value, fill, fx: boundColumn(props.fx, table), fy: boundColumn(props.fy, table) },
      formatBand,
    ),
    constantFill: literal === undefined ? null : String(literal),
    valueColumn: value,
    fillColumn: fill ?? null,
  };
}

/** {@link barBandsFor} across every mark, in mark order, dropping the marks that aren't bars. */
export function barBandsForMarks(
  marks: MarkWithDataTable[],
  formatBand: (band: unknown) => string,
): MarkBarBands[] {
  return marks.flatMap((entry) => {
    const bands = barBandsFor(entry, formatBand);
    return bands === null ? [] : [bands];
  });
}
