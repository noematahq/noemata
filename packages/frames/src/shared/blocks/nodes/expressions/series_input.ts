import type { Column } from '@noemata/table/column.ts';
import { unpackGrain, unpackPair } from '@noemata/table/pair.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';
import { timeAxisColumnOf } from '../../../time/time_context.ts';
import { TIME_BUCKET, TIMESTAMP } from '../../../db/frame_runtime.ts';

/**
 * Shared input plumbing for the expressions that read a numeric series
 * off a table and annotate it (`@expr/changes`, `@expr/baseline`):
 * axis resolution, per-`by` series collection, and the naming of
 * appended columns.
 */

/**
 * Ceiling on points per series. The heaviest consumer (`@expr/changes`'
 * segmentation) is quadratic in the worst case at roughly 3s at this
 * size, and a series this long is a raw-events table, not a bucketed
 * timeseries; refuse with the remedy instead of stalling the tab.
 */
export const MAX_SERIES_POINTS = 10_000;

/** Time columns tried, in order, when the table carries no time context. */
const DEFAULT_ALONG: readonly string[] = [TIME_BUCKET, TIMESTAMP];

/**
 * One `by` series: its key and its finite observations, ascending by axis.
 * The three arrays have one entry per observation.
 */
export interface SeriesGroup {
  key: readonly unknown[];
  /** Source row of each observation. */
  rows: Int32Array;
  /** Axis value of each observation, ascending. */
  x: Float64Array;
  /** Value of each observation. */
  y: Float64Array;
}

/**
 * The axis column: `along` when given, else the axis the table's own
 * time context names, else the probed defaults. The context leads so a
 * renamed bucket column is still found, and so change rows from a
 * time-shifted series carry the shift for downstream consumers to
 * re-base — the cells themselves hold effective time, like every other
 * table's.
 */
export function resolveSeriesAxis(
  from: Table,
  along: string | undefined,
  expression: string,
): string {
  if (along !== undefined) {
    if (!from.hasColumn(along)) {
      throw new Error(`${expression}: no column named "${along}" in the source table`);
    }
    return along;
  }
  const fromContext = timeAxisColumnOf(from);
  if (fromContext !== undefined) {
    return fromContext;
  }
  const found = DEFAULT_ALONG.find((name) => from.hasColumn(name));
  if (!found) {
    throw new Error(
      `${expression}: the source table carries no time context and none of ` +
        `${DEFAULT_ALONG.join(', ')} — set \`along\` to the axis column`,
    );
  }
  return found;
}

/**
 * The finite `(x, y)` observations of every `by` series, ascending by
 * axis, each remembering its source row. Rows with a null or
 * non-finite axis or value cell are left out — they pass through the
 * caller's output but carry no observation.
 */
export function collectSeriesGroups(
  from: Table,
  {
    value,
    along,
    by = [],
    expression,
  }: { value: string; along: string; by?: readonly string[]; expression: string },
): SeriesGroup[] {
  requireSeriesColumns(from, [value, ...by], expression);
  const alongValues = from.getChild(along).toArray();
  const valueValues = seriesColumn(from.getChild(value)).toArray();

  const groups =
    by.length > 0
      ? groupbyTable(from, by).groups
      : [{ key: [], indices: allIndices(from.numRows) }];

  return groups.map(({ key, indices }) => {
    const capacity = indices.length;
    const rows = new Int32Array(capacity);
    const x = new Float64Array(capacity);
    const y = new Float64Array(capacity);
    let count = 0;
    for (let i = 0; i < capacity; i += 1) {
      const row = indices[i];
      const xValue = toFiniteNumber(alongValues[row], along, expression);
      const yValue = toFiniteNumber(valueValues[row], value, expression);
      if (xValue !== null && yValue !== null) {
        rows[count] = row;
        x[count] = xValue;
        y[count] = yValue;
        count += 1;
      }
    }
    if (count > MAX_SERIES_POINTS) {
      throw new Error(
        `${expression}: a series has ${count} points, over the ` +
          `${MAX_SERIES_POINTS} limit — aggregate into coarser buckets or narrow the time range`,
      );
    }
    return sortByAxis(key, rows.subarray(0, count), x.subarray(0, count), y.subarray(0, count));
  });
}

/** Throws when `from` lacks one of the `value` / `by` columns `names`. */
export function requireSeriesColumns(
  from: Table,
  names: readonly string[],
  expression: string,
): void {
  for (const name of names) {
    if (!from.hasColumn(name)) {
      throw new Error(`${expression}: no column named "${name}" in the source table`);
    }
  }
}

/**
 * Returns observations in ascending axis order. Equal axis values retain
 * source order. Already ascending arrays are returned without copying.
 */
function sortByAxis(
  key: readonly unknown[],
  rows: Int32Array,
  x: Float64Array,
  y: Float64Array,
): SeriesGroup {
  const n = x.length;
  let ascending = true;
  for (let i = 1; i < n && ascending; i += 1) {
    ascending = x[i - 1] <= x[i];
  }
  if (ascending) {
    return { key, rows, x, y };
  }
  const order = allIndices(n);
  order.sort((a, b) => x[a] - x[b]);
  const sorted: SeriesGroup = {
    key,
    rows: new Int32Array(n),
    x: new Float64Array(n),
    y: new Float64Array(n),
  };
  for (let i = 0; i < n; i += 1) {
    const source = order[i];
    sorted.rows[i] = rows[source];
    sorted.x[i] = x[source];
    sorted.y[i] = y[source];
  }
  return sorted;
}

/**
 * The plain per-bucket series behind a value column, following the
 * convention numeric consumers share (`@block/stat`): a grain struct
 * yields its per-bucket half, and a pair its foreground — the current
 * window's own readings, since the background is a comparison series
 * from another window. The passthrough output keeps the original
 * column intact either way.
 */
function seriesColumn(column: Column): Column {
  const grain = unpackGrain(column)?.series ?? column;
  return unpackPair(grain)?.foreground ?? grain;
}

/**
 * The appended columns' output names — `names` mapped through `as` —
 * checked against each other and against the source table's columns,
 * since every source column passes through.
 */
export function resolveAppendedNames(
  from: Table,
  names: readonly string[],
  as: Readonly<Partial<Record<string, string>>> | undefined,
  expression: string,
): string[] {
  const seen = new Set<string>();
  return names.map((name) => {
    const output = as?.[name] ?? name;
    if (from.hasColumn(output)) {
      throw new Error(
        `${expression}: the source table already has a column named "${output}" — ` +
          `rename the appended column via \`as\`, or the source column in the query`,
      );
    }
    if (seen.has(output)) {
      throw new Error(`${expression}: \`as\` maps two appended columns to "${output}"`);
    }
    seen.add(output);
    return output;
  });
}

/**
 * `meta` without its codec: derived floats keep the value column's
 * presentation meta (format, label), but a physical-type-bound codec
 * would reject them.
 */
export function stripCodec(meta: ColumnMeta | undefined): ColumnMeta | undefined {
  if (meta === undefined || meta.codec === undefined) {
    return meta;
  }
  const { codec: _codec, ...rest } = meta;
  return rest;
}

function allIndices(numRows: number): Int32Array {
  const indices = new Int32Array(numRows);
  for (let i = 0; i < numRows; i += 1) {
    indices[i] = i;
  }
  return indices;
}

/**
 * Coerce an axis/value cell to a finite number: `null` for a missing
 * cell (the row is skipped as a gap), a throw for a non-numeric column
 * — silently skipping every row would read as "no changes".
 */
function toFiniteNumber(cell: unknown, columnName: string, expression: string): number | null {
  if (cell === null || cell === undefined) {
    return null;
  }
  if (typeof cell === 'number') {
    return Number.isFinite(cell) ? cell : null;
  }
  if (typeof cell === 'bigint') {
    const converted = Number(cell);
    return Number.isFinite(converted) ? converted : null;
  }
  throw new Error(
    `${expression}: column "${columnName}" holds ${typeof cell} values — ` +
      `it must be numeric or a timestamp`,
  );
}
