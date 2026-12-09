import { columnFromArray, Type } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import type { Table } from '@noemata/table/table.ts';
import { type TimeContext } from '@noemata/table/time_context.ts';
import {
  TIMESTAMP,
  TIME_BUCKET,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
} from '../db/frame_runtime.ts';
import { buildTimeBuckets } from './build_time_buckets.ts';

/**
 * Names the query layer reserves for the scalars `applyContext` injects. A
 * column under one of these names is query scaffolding whatever the table's own
 * context points at.
 */
const RESERVED_QUERY_COLUMNS: readonly string[] = [
  TIMESTAMP,
  TIME_BUCKET,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_GRAIN,
  TIME_START,
  TIME_END,
];

/** The {@link TimeContext} a table carries, or `undefined` for a table with no time semantics. */
export function timeContextOf(table: Table): TimeContext | undefined {
  return table.meta.time;
}

/**
 * The column a consumer plots time against: the bucket when the result is
 * bucketed, else the query's own timestamp. Bucket-first even when both are
 * present, because everything downstream of this reads the answer as a bucket
 * start — the gap-fill grid completes it, the over-time retag measures a rect
 * from it, and a shift moves it onto the displayed window. A per-row timestamp
 * is null on a gap-filled row and has no bucket end, so binding it would leave
 * those rows unplaced and every rect unmeasured.
 *
 * `undefined` when neither pointer survived (a projection that kept no time
 * column) — the caller then has a window but nothing to draw it against.
 */
export function timeAxisColumn(time: TimeContext): string | undefined {
  return time.buckets?.column ?? time.timestampColumn;
}

/** {@link timeAxisColumn} for a table, `undefined` when it carries no context. */
export function timeAxisColumnOf(table: Table): string | undefined {
  const time = table.meta.time;
  return time === undefined ? undefined : timeAxisColumn(time);
}

/** The columns a {@link TimeContext} points at, in axis-first order. */
export function timePointerColumns(time: TimeContext): string[] {
  const pointers: string[] = [];
  if (time.buckets !== undefined) {
    pointers.push(time.buckets.column);
  }
  if (time.timestampColumn !== undefined && time.timestampColumn !== time.buckets?.column) {
    pointers.push(time.timestampColumn);
  }
  return pointers;
}

/**
 * The columns a table carries for the query rather than for the reader: the
 * names `applyContext` reserves for its injected scalars, plus any column the
 * table's own context points at. A consumer looking for the measurements skips
 * these.
 */
export function scaffoldColumns(table: Table): Set<string> {
  const scaffold = new Set<string>(RESERVED_QUERY_COLUMNS);
  const time = table.meta.time;
  if (time !== undefined) {
    for (const pointer of timePointerColumns(time)) {
      scaffold.add(pointer);
    }
  }
  return scaffold;
}

/** Grids memoized by the identity of the context object transforms carry. */
const bucketGridCache = new WeakMap<TimeContext, Float64Array>();

/**
 * The bucket starts the query's grid covers, as epoch milliseconds, over the
 * **effective** window — so a shifted series enumerates its own buckets rather
 * than the displayed ones. `undefined` for an unbucketed result.
 *
 * The grid is memoized by {@link TimeContext} identity because it depends on
 * `effective` and `timezone` as well as `buckets`. The returned `ArrayLike`
 * type does not expose mutation methods; typed arrays cannot be frozen. Every
 * pointer-preserving transform of a table passes its context on by identity, so
 * the marks derived from one query result share a single grid; a query that
 * shapes another query's result mints its own context and so its own grid.
 */
export function bucketGrid(time: TimeContext): ArrayLike<number> | undefined {
  const buckets = time.buckets;
  if (buckets === undefined) {
    return undefined;
  }
  const cached = bucketGridCache.get(time);
  if (cached !== undefined) {
    return cached;
  }
  const grid = buildTimeBuckets({
    start: time.effective.start,
    end: time.effective.end,
    interval: buckets.interval,
    timezone: time.timezone,
  });
  bucketGridCache.set(time, grid);
  return grid;
}

/** Derived columns, keyed on the context and then the source column instance. */
const alignedTimeCache = new WeakMap<TimeContext, WeakMap<Column, Column>>();

/**
 * A temporal column with a fixed offset added to every cell; nulls stay null.
 * `undefined` for a column that is not `Timestamp` — the pointers are names, so
 * a transform may have replaced the column with a value the shift cannot be
 * added to, and returning `undefined` there is what stops the arithmetic from
 * running. (`Table.fromArrow` normalizes every temporal column to
 * `Timestamp[MILLISECOND]`, so no other temporal type reaches a consumer.)
 */
export function shiftTemporalColumn(column: Column, shiftMs: number): Column | undefined {
  if (column.type.typeId !== Type.Timestamp) {
    return undefined;
  }
  if (shiftMs === 0) {
    return column;
  }
  const values = Array.from(column.toArray(), (value) =>
    typeof value === 'number' ? value + shiftMs : null,
  );
  return new Column(columnFromArray(values, column.type), column.meta);
}

/**
 * The table's time axis mapped onto the ambient window: the axis column itself
 * for an unshifted result, and a derived column with `shiftMs` added to every
 * cell for a shifted one — so a `previous_period` series overlays the current
 * one on a shared axis.
 *
 * `undefined` when the table has no time context, when the named column is
 * absent, or when {@link shiftTemporalColumn} refuses its type.
 *
 * Memoized per (context, column) pair, both of which a pointer-preserving
 * transform passes on by identity — so marks over one table share a derivation.
 */
export function alignedTime(table: Table, column: string): Column | undefined {
  const time = timeContextOf(table);
  if (time === undefined) {
    return undefined;
  }
  const source = table.tryGetChild(column);
  if (source === undefined) {
    return undefined;
  }
  if (time.shiftMs === 0) {
    return shiftTemporalColumn(source, 0);
  }
  const perColumn = alignedTimeCache.get(time) ?? new WeakMap<Column, Column>();
  alignedTimeCache.set(time, perColumn);
  const cached = perColumn.get(source);
  if (cached !== undefined) {
    return cached;
  }
  const shifted = shiftTemporalColumn(source, time.shiftMs);
  if (shifted === undefined) {
    return undefined;
  }
  perColumn.set(source, shifted);
  return shifted;
}
