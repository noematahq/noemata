import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import type { Table } from '@noemata/table/table.ts';
import type { DensifyFillValue } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import { timeAxisColumnOf, timeContextOf } from '../../../../time/time_context.ts';
import { densify } from '../../expressions/densify/densify.ts';
import type { ElementMark, ElementMarkType } from '../plot/marks/mark.ts';

export interface DensifyArgs {
  along: QueryColumnIdentifierText;
  by: QueryColumnIdentifierText[];
  fill: DensifyFillValue;
}

/**
 * What an empty bucket means per mark shape, when the author names no `fill`.
 *
 * A shape that reads as an amount accumulated over its bucket — a bar, an area,
 * and the stacks they form — counts nothing as `0`. A shape that reads as a
 * level sampled at the bucket — a line, a heatmap cell — has no reading to draw
 * there, so it takes `null` and renders as a break (a line) or a blank cell.
 *
 * A mark not listed here never gap-fills: it either has no bucket axis (a dot,
 * a rule) or spans its own edges (a rect).
 *
 * TODO(measure-kind-fill): default from the bound column's measure kind once
 * `columnMeta` carries one — a `counter` or `rate` is `0` where nothing was
 * counted, while a `level`, `quantile`, or `mean` has no value there whichever
 * mark draws it.
 */
const MARK_FILL_DEFAULTS: Partial<Record<ElementMarkType, DensifyFillValue>> = {
  barX: 0,
  barY: 0,
  areaX: 0,
  areaY: 0,
  lineX: null,
  lineY: null,
  cell: null,
};

/**
 * The bucket axis a mark gap-fills along: the table's time axis when its rows
 * are bucketed, `undefined` otherwise. A result that is windowed but not
 * bucketed has no grid to complete.
 */
function bucketAxis(table: Table): string | undefined {
  return timeContextOf(table)?.buckets === undefined ? undefined : timeAxisColumnOf(table);
}

/**
 * Gap-fills a mark's table so it has a value at every bucket of the query's
 * grid — the bucket universe rides on the table's time context, so a bucket the
 * query returned no row for is still drawn. A line breaks at an empty bucket, a
 * bar or area reads it as `0`, and a `cell` leaves it blank; `fill` overrides
 * that per mark. A mark over an unbucketed table passes through.
 *
 * Runs on the raw axis column, before a shifted series is re-based, so the
 * values it fills against are the ones the query's own grid sits on.
 */
export function densifyMarkTable(table: Table, mark: ElementMark, fill?: DensifyFillValue): Table {
  const args = densifyArgs(mark, bucketAxis(table), fill);
  return args ? densify(table, args) : table;
}

/**
 * The densify plan for a lowered mark, or `undefined` when it needs no gap-fill.
 *
 * `axis` is the mark table's bucket axis (see {@link bucketAxis}); `fill` is the
 * authored override, omitted to take the mark's own default. A mark whose domain
 * channel binds something else — an explicit categorical domain, a ranked bar —
 * is left alone, and so is every mark over an unbucketed table.
 */
export function densifyArgs(
  mark: ElementMark,
  axis: string | undefined,
  fill?: DensifyFillValue,
): DensifyArgs | undefined {
  const { type, value } = fromExternalVariant(mark) as {
    type: ElementMarkType;
    value: Record<string, unknown>;
  };

  // A `null` in the table is a policy, not an absence: only a mark missing from
  // it passes through unfilled.
  const markFill = MARK_FILL_DEFAULTS[type];
  if (markFill === undefined) {
    return undefined;
  }
  // An authored `null` is a value, not an absence — `??` would read it as one.
  const gapFill = fill === undefined ? markFill : fill;

  // A heatmap densifies its 2-D grid (every x × y cell present), whether its x
  // is the time bucket or a plain category.
  if (type === 'cell') {
    if (typeof value.y !== 'string') {
      return undefined;
    }
    const along = typeof value.x === 'string' ? value.x : axis;
    // A cell whose two axes bind the same column has one dimension, not
    // a grid — there is nothing to gap-fill against.
    if (along === undefined || value.y === along) {
      return undefined;
    }
    return { along, by: [value.y], fill: gapFill };
  }

  if (axis === undefined) {
    return undefined;
  }

  // The time axis is the position axis the mark is NOT measuring on: x for the
  // y-oriented marks, y for the `*X` marks — unless a facet holds the buckets
  // and the position axis holds the series, which is how a grouped bar puts one
  // bar per series inside each bucket's band.
  const positionAxis = type.endsWith('X') ? value.y : value.x;
  const facet = type.endsWith('X') ? value.fy : value.fx;
  const along = facet === axis ? facet : positionAxis;
  if (along !== axis) {
    return undefined;
  }
  // Whatever partitions the rows alongside the axis is a series: a colour or a
  // facet, and — for a faceted bar — the position axis the bars group along.
  // A channel bound to the time axis itself is not a series: it repeats the
  // axis, and a grid cannot be both expanded along and grouped by one column.
  const by = [value.fill, value.stroke, value.z, value.fx, value.fy, positionAxis].filter(
    (channel): channel is QueryColumnIdentifierText =>
      typeof channel === 'string' && channel !== along,
  );
  return { along, by: [...new Set(by)], fill: gapFill };
}
