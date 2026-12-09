import type {
  AbsoluteTimerange,
  TimeInterval,
  Timezone,
} from '@noemata/std/timerange/timerange_types.ts';
import type { TableMeta } from './value_meta.ts';

/** Query-result time metadata: the covered window, bucket grid, and time-column names. */
export interface TimeContext {
  /** The ambient window the consumer displays (unshifted). */
  window: AbsoluteTimerange;
  /** The window the rows cover: `window` with the query's transform applied. */
  effective: AbsoluteTimerange;
  /** `window.start - effective.start` for a shifted query; 0 otherwise. */
  shiftMs: number;
  /** Bucket-alignment timezone for the grid and display. */
  timezone: Timezone;
  /** Set when the result is bucketed, absent otherwise. */
  buckets?: {
    /** Name of the bucket column in this table. */
    column: string;
    /** Calendar-aware bucket width. */
    interval: TimeInterval;
  };
  /** Name of the raw timestamp column, when the query returned one. */
  timestampColumn?: string;
}

/** How an operator changed the column set its time pointers name. */
export interface TimeContextCarry {
  /** The output table's column names. */
  columns: readonly string[];
  /** `{ oldName: newName }` for columns the operator renamed. */
  renames?: Readonly<Record<string, string>>;
}

/**
 * Move a {@link TimeContext}'s column pointers through an operator that
 * renamed or dropped columns: a renamed pointer follows its column, and a
 * pointer whose column is gone from the output is dropped (`buckets` as a
 * whole when its column goes).
 *
 * The context itself survives pointer loss: `window`, `effective`,
 * `shiftMs`, and `timezone` are properties of the rows rather than of any
 * column, so a projection that keeps no time column still reports the
 * window its rows came from. Returns the input instance when nothing moved.
 *
 * Dropping is handled for every operator by the `Table` constructor, which
 * prunes pointers that name no column of the schema it is given. Call this
 * directly only where the operator knows something the schema does not — a
 * rename mapping, or a column set other than the constructed table's.
 */
export function carryTimeContext(
  time: TimeContext | undefined,
  { columns, renames }: TimeContextCarry,
): TimeContext | undefined {
  if (time === undefined) {
    return undefined;
  }
  // Check each pointer with includes instead of allocating a Set for every
  // table constructed with a time context.
  const survivor = (name: string | undefined): string | undefined => {
    if (name === undefined) {
      return undefined;
    }
    // Own keys only: a column named after an `Object.prototype` member
    // would otherwise resolve to that member and read as renamed.
    const renamed = renames && Object.hasOwn(renames, name) ? renames[name]! : name;
    return columns.includes(renamed) ? renamed : undefined;
  };
  const bucketColumn = survivor(time.buckets?.column);
  const timestampColumn = survivor(time.timestampColumn);
  if (bucketColumn === time.buckets?.column && timestampColumn === time.timestampColumn) {
    return time;
  }
  const { buckets: _buckets, timestampColumn: _timestampColumn, ...rest } = time;
  return {
    ...rest,
    ...(bucketColumn !== undefined &&
      time.buckets && { buckets: { ...time.buckets, column: bucketColumn } }),
    ...(timestampColumn !== undefined && { timestampColumn }),
  };
}

/**
 * Table-level metadata with its {@link TimeContext} pointers carried
 * through a column-set change. Returns the input instance when the context
 * did not move, and allocates nothing for a table that carries no context.
 */
export function carryTimeMeta(meta: TableMeta, carry: TimeContextCarry): TableMeta {
  if (meta.time === undefined) {
    return meta;
  }
  const time = carryTimeContext(meta.time, carry);
  if (time === meta.time) {
    return meta;
  }
  return { ...meta, time };
}
