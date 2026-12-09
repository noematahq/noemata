import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Column } from '@noemata/table/column.ts';
import type { DensifyFillValue } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import {
  alignedTime,
  shiftTemporalColumn,
  timeAxisColumnOf,
  timeContextOf,
  timePointerColumns,
} from '../../../../time/time_context.ts';
import { densifyMarkTable } from './plot_densify.ts';
import { retagMark, rewriteOverTimeMark } from './plot_over_time.ts';
import { BUCKET_END, TIMESTAMP_ALIGNED, type ElementMark } from './marks/mark.ts';

/** A lowered mark, its render-ready table, and the column its time channel binds. */
export interface PreparedMark {
  mark: ElementMark;
  table: Table;
  /**
   * The column the mark reads time from after preparation — the table's own
   * axis, or the derived {@link TIMESTAMP_ALIGNED} column for a shifted series.
   * `undefined` when the table carries no time axis at all.
   */
  timeAxis: string | undefined;
}

/**
 * The channels a shifted result's time columns are re-based on: the positional
 * pair and its edges, plus the facets, since a bar grouped by bucket bands the
 * displayed window like any axis. A `fill` or `stroke` encoding the bucket is a
 * readout of the instant the row was measured at, and keeps it.
 */
const REBASED_CHANNELS = ['x', 'y', 'x1', 'x2', 'y1', 'y2', 'fx', 'fy'] as const;

/**
 * Prepare one lowered mark's data for render, in the order the three steps
 * depend on each other:
 *
 * 1. gap-fill the bucket grid, along the table's own axis — the values the
 *    query's grid sits on; `fill` is the mark's authored gap value, omitted to
 *    take the default for its shape;
 * 2. retag a bar / cell over that axis to its bucket-wide rect form, deriving
 *    each bucket's end from the same unshifted grid;
 * 3. re-base a shifted series onto the ambient window, so a `previous_period`
 *    overlays the current one.
 *
 * The shift comes last because both steps above read the window the rows were
 * fetched for, and only the drawing position belongs on the displayed one.
 */
export function prepareMarkTable(
  table: Table,
  mark: ElementMark,
  fill?: DensifyFillValue,
): PreparedMark {
  const densified = densifyMarkTable(table, mark, fill);
  const axis = timeAxisColumnOf(densified);
  const overTime = rewriteOverTimeMark(densified, mark, axis);
  return alignShiftedTime(overTime.table, overTime.mark, axis);
}

/**
 * Add each of the shifted table's time columns re-based onto the ambient
 * window, and point the mark's positional and facet channels at them. The
 * source columns stay on the table, so a readout still has the instants the
 * rows were measured at.
 *
 * A shifted rect keeps its own bucket's real width: {@link BUCKET_END} moves by
 * the same offset rather than being re-derived on the displayed grid, because
 * a February bucket re-tiled onto a March slot would be neither month's width.
 * A channel bound to a column that is not one of the context's pointers — an
 * authored end column on a rect — is left where it is, so such a mark keeps
 * drawing against the unshifted instants.
 *
 * A pass-through for an unshifted result (which already draws on the ambient
 * window), for a mark that binds no time column, and for a column the shift
 * cannot apply to — see {@link shiftTemporalColumn}.
 */
function alignShiftedTime(table: Table, mark: ElementMark, axis: string | undefined): PreparedMark {
  const time = timeContextOf(table);
  if (time === undefined || time.shiftMs === 0) {
    return { mark, table, timeAxis: axis };
  }
  const pointers = new Set(timePointerColumns(time));
  const { type, value } = fromExternalVariant(mark) as {
    type: string;
    value: Record<string, unknown>;
  };
  const bound = REBASED_CHANNELS.filter((channel) => {
    const column = value[channel];
    return typeof column === 'string' && pointers.has(column);
  });
  if (bound.length === 0) {
    return { mark, table, timeAxis: axis };
  }

  let next = table;
  const aligned = new Map<string, string>();
  for (const channel of bound) {
    const pointer = value[channel] as string;
    if (aligned.has(pointer)) {
      continue;
    }
    // Read from `table`, not `next`: the memo is keyed on the source `Column`
    // instance, and each appended column mints a fresh table wrapper.
    const column = alignedTime(table, pointer);
    if (column === undefined) {
      continue;
    }
    const name = alignedColumnName(pointer, axis);
    next = replaceOrAdd(next, name, column);
    aligned.set(pointer, name);
  }
  if (aligned.size === 0) {
    return { mark, table, timeAxis: axis };
  }

  const end = next.tryGetChild(BUCKET_END);
  const shiftedEnd = end === undefined ? undefined : shiftTemporalColumn(end, time.shiftMs);
  if (shiftedEnd !== undefined) {
    next = next.map({ [BUCKET_END]: { column: shiftedEnd } });
  }

  const rebound = { ...value };
  for (const channel of bound) {
    const name = aligned.get(value[channel] as string);
    if (name !== undefined) {
      rebound[channel] = name;
    }
  }
  return {
    mark: retagMark(type, rebound),
    table: next,
    timeAxis: axis === undefined ? undefined : (aligned.get(axis) ?? axis),
  };
}

/**
 * The column an aligned copy lands under. The table's own axis takes the plain
 * {@link TIMESTAMP_ALIGNED} name; a second pointer (a raw timestamp beside the
 * bucket a mark draws on) is qualified by the column it came from.
 */
function alignedColumnName(pointer: string, axis: string | undefined): string {
  return pointer === axis ? TIMESTAMP_ALIGNED : `${TIMESTAMP_ALIGNED}:${pointer}`;
}

/** Splice a column in under `name`, replacing one already there. */
function replaceOrAdd(table: Table, name: string, column: Column): Table {
  const entry = { [name]: { column } };
  return table.hasColumn(name) ? table.map(entry) : table.derive(entry);
}
