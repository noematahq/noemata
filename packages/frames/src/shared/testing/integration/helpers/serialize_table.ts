import type { Table } from '@noemata/table/table.ts';

/**
 * Normalize a single cell so Arrow-backed values compare cleanly with
 * `.toEqual()`:
 * - `bigint` (ClickHouse `UInt64`/`Int64` counts, sums) → `number`. Safe for
 *   the small magnitudes this suite produces.
 * - `Date` (bucket/timestamp columns) → unix ms `number`.
 * Everything else passes through unchanged.
 */
function normalizeCell(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  return value;
}

function compareRows(
  keys: readonly string[],
): (a: Record<string, unknown>, b: Record<string, unknown>) => number {
  return (a, b) => {
    for (const key of keys) {
      const av = a[key];
      const bv = b[key];
      if (av === bv) {
        continue;
      }
      if (typeof av === 'number' && typeof bv === 'number') {
        return av - bv;
      }
      return String(av).localeCompare(String(bv));
    }
    return 0;
  };
}

export interface TableToRowsOptions {
  /** Restrict (and order) output columns. Defaults to all table columns. */
  columns?: readonly string[];
  /** Sort rows by these columns for a deterministic, diff-friendly order. */
  sortBy?: readonly string[];
}

/**
 * Materialize a {@link Table} into plain, normalized row objects suitable for
 * `.toEqual()`. Following the repo convention, prefer asserting one serialized
 * structure over many individual cell assertions.
 */
export function tableToRows(table: Table, options?: TableToRowsOptions): Record<string, unknown>[] {
  const columns = options?.columns ?? table.names;
  // Fail loudly on a missing/renamed column rather than silently emitting
  // `undefined` (which would let assertions pass against the wrong shape and
  // turn `sortBy` into a no-op).
  const available = new Set(table.names);
  for (const column of columns) {
    if (!available.has(column)) {
      throw new Error(
        `tableToRows: column "${column}" not in result (have: ${table.names.join(', ') || '<none>'})`,
      );
    }
  }
  for (const key of options?.sortBy ?? []) {
    if (!columns.includes(key)) {
      throw new Error(`tableToRows: sortBy column "${key}" is not among the selected columns`);
    }
  }

  const rows = table
    .toRecords()
    .map((record) =>
      Object.fromEntries(columns.map((column) => [column, normalizeCell(record[column])])),
    );
  if (options?.sortBy) {
    rows.sort(compareRows(options.sortBy));
  }
  return rows;
}

/**
 * Convenience for single-row results (scalars, totals). Throws if the table
 * does not contain exactly one row, surfacing shape bugs loudly.
 */
export function singleRow(table: Table, columns?: readonly string[]): Record<string, unknown> {
  const rows = tableToRows(table, columns ? { columns } : undefined);
  if (rows.length !== 1) {
    throw new Error(`Expected exactly one row, got ${rows.length}`);
  }
  return rows[0];
}
