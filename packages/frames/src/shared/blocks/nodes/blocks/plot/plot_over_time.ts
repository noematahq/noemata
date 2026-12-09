import { columnFromArray } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { epochGridWidthMs, nextGridBoundary } from '@noemata/std/timerange/time_grid.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { type TimeContext } from '@noemata/table/time_context.ts';
import { Column } from '@noemata/table/column.ts';
import type { Table } from '@noemata/table/table.ts';
import { timeContextOf } from '../../../../time/time_context.ts';
import { BUCKET_END, type ElementMark } from '../plot/marks/mark.ts';

/**
 * Rewrites a bar / cell over the time axis to its bucket-wide rect form — parity
 * with `@block/plot`. A band scale emits one tick per bucket (which overflows a
 * wide range); a continuous `rectY` / `rectX` lets Plot auto-thin ticks and draw
 * bucket-wide bars.
 *
 * How the width is expressed depends on the bucket grid. A grid of equal
 * widths counted from the epoch rides on Plot's numeric `interval`. Other grids — and every heatmap, where a numeric
 * `interval` on a utc scale inflates the domain to centuries — carry a
 * {@link BUCKET_END} column instead and are drawn between explicit edges.
 *
 * `axis` is the column the mark's time channel binds. No-op when the table's
 * rows aren't bucketed, or when the mark's domain is something else (a ranked
 * categorical bar).
 */
export function rewriteOverTimeMark(
  table: Table,
  mark: ElementMark,
  axis: string | undefined,
): { mark: ElementMark; table: Table } {
  const { type, value } = fromExternalVariant(mark) as {
    type: string;
    value: Record<string, unknown>;
  };
  const time = timeContextOf(table);
  const buckets = time?.buckets;
  if (time === undefined || buckets === undefined || axis === undefined) {
    return { mark, table };
  }
  // Plot floors a numeric `interval` to multiples from the epoch, which matches
  // the query's grid only when `epochGridWidthMs` returns a width.
  const width = epochGridWidthMs(buckets.interval);
  const edged = width === null;
  const interval = width ?? intervalToMs(buckets.interval);

  if (type === 'barY' && value.x === axis) {
    const { x: _x, ...rest } = value;
    return edged
      ? {
          mark: retagMark('rectY', { ...rest, x1: axis, x2: BUCKET_END }),
          table: withEnd(table, axis, time),
        }
      : { mark: retagMark('rectY', { ...value, interval }), table };
  }
  if (type === 'barX' && value.y === axis) {
    const { y: _y, ...rest } = value;
    return edged
      ? {
          mark: retagMark('rectX', { ...rest, y1: axis, y2: BUCKET_END }),
          table: withEnd(table, axis, time),
        }
      : { mark: retagMark('rectX', { ...value, interval }), table };
  }
  if (type === 'cell' && value.x === axis) {
    // A heatmap always draws between edges; `interval` rides along only so
    // `to_plot_mark` can tell a time heatmap from a categorical `cell`.
    return {
      mark: retagMark('heatmap', { ...value, interval }),
      table: withEnd(table, axis, time),
    };
  }

  return { mark, table };
}

/** Re-tag a mark's props under a different element type. The tag is a runtime value, so TS can't narrow it to a `ElementMark` variant. */
export function retagMark(tag: string, props: Record<string, unknown>): ElementMark {
  return { [tag]: props } as unknown as ElementMark;
}

/** The table with a {@link BUCKET_END} column holding each row's end-of-bucket instant. */
function withEnd(table: Table, axis: string, time: TimeContext): Table {
  const column = table.tryGetChild(axis);
  if (column === undefined) {
    return table;
  }
  return table.derive({ [BUCKET_END]: { column: bucketEndColumn(column, time) } });
}

/**
 * Each row's end-of-bucket instant: the next bucket start on the query's own
 * grid, so a calendar bucket ends exactly where the following one begins.
 * Memoized per start, since a bucketed result repeats each start once per series.
 */
function bucketEndColumn(column: Column, time: TimeContext): Column {
  const buckets = time.buckets;
  if (buckets === undefined) {
    throw new Error('bucketEndColumn: the time context is not bucketed');
  }
  const ends = new Map<number, number>();
  const values = Array.from(column.toArray(), (start) => {
    if (typeof start !== 'number') {
      return null;
    }
    const cached = ends.get(start);
    if (cached !== undefined) {
      return cached;
    }
    const end = nextGridBoundary(start, buckets.interval, time.timezone);
    ends.set(start, end);
    return end;
  });
  return new Column(columnFromArray(values, column.type));
}
