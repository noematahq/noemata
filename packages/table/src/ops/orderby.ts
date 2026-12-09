import type { Table } from '@noemata/table/table.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';

export interface OrderbyKey {
  readonly column: string;
  readonly direction?: 'asc' | 'desc';
  /**
   * Where nulls go relative to non-nulls. Defaults to `'last'` for
   * ascending and `'first'` for descending, matching SQL's
   * standard `NULLS LAST` / `NULLS FIRST` semantics.
   */
  readonly nulls?: 'first' | 'last';
  /**
   * Rank by position in this list instead of by the values themselves — the
   * in-memory counterpart to MySQL's `ORDER BY FIELD(col, …)`, for a column
   * whose meaningful order is a vocabulary rather than its own collation
   * (a severity, a lifecycle stage). Values the list doesn't mention sort
   * after every value it does, among themselves by their natural order.
   *
   * Matching is exact (`Map` / `SameValueZero`), so `'1'` and `1` are
   * different entries — the same rule Plot applies when it matches a
   * categorical scale's domain against a channel.
   */
  readonly values?: readonly unknown[];
  /**
   * Compares string cells instead of using `<` and `>`. Descending order
   * reverses the result; other cell types keep their natural order.
   */
  readonly compareStrings?: (a: string, b: string) => number;
}

interface NormalizedKey {
  readonly column: string;
  readonly dir: 1 | -1;
  /** Sentinel comparison value for nulls (-Infinity / +Infinity). */
  readonly nullsFirst: boolean;
  /** Value → position, from {@link OrderbyKey.values}. */
  readonly ranks?: ReadonlyMap<unknown, number>;
  readonly compareStrings?: (a: string, b: string) => number;
}

function normalizeKey(key: string | OrderbyKey): NormalizedKey {
  if (typeof key === 'string') {
    return { column: key, dir: 1, nullsFirst: false };
  }
  const direction = key.direction ?? 'asc';
  const dir: 1 | -1 = direction === 'asc' ? 1 : -1;
  // Default to `NULLS LAST` for BOTH directions, matching the modern
  // ClickHouse / DuckDB / Apache Doris defaults — and the in-memory
  // executor that runs alongside those databases. The SQL-standard
  // default (NULLS FIRST on DESC) was previously here, but none of the
  // databases we target use it, and the divergence silently changed the
  // surviving rows under a `LIMIT N` cut. Callers that want NULLS
  // FIRST must opt in via the explicit `nulls` field.
  const nulls = key.nulls ?? 'last';
  return {
    column: key.column,
    dir,
    nullsFirst: nulls === 'first',
    ...(key.values && { ranks: new Map(key.values.map((value, index) => [value, index])) }),
    compareStrings: key.compareStrings,
  };
}

/**
 * Sort rows by one or more keys with SQL-aligned null placement.
 *
 * Comparisons are stable: equal-key rows keep their original order.
 * `Date` cells compare by their underlying millisecond value;
 * primitives compare with `<`/`>`; everything else stringifies (a
 * deliberately blunt fallback — explicit ordering on complex cells
 * should pre-extract a primitive via {@link Table.derive}).
 *
 * The result's {@link Table.ordering} is `keys` up to the first key that
 * ranks by a `values` list or orders strings with `compareStrings`.
 */
export function orderbyTable(table: Table, keys: readonly (string | OrderbyKey)[]): Table {
  if (keys.length === 0) {
    return table;
  }
  const normalized = keys.map(normalizeKey);
  // Materialize each key column up front: the comparator runs O(n log n)
  // times, and reading a cell off a variable-width Arrow column decodes it
  // on every call — sorting 176k rows by a string key cost ~6M decodes.
  const cols = normalized.map((k) => table.getChild(k.column).toArrow().toArray());

  const n = table.numRows;
  const indices = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    indices[i] = i;
  }

  // The tie-break on the original index keeps equal-key rows in their input order.
  indices.sort((a, b) => {
    for (let k = 0; k < normalized.length; k += 1) {
      const cmp = compareCells(cols[k][a], cols[k][b], normalized[k]);
      if (cmp !== 0) {
        return cmp;
      }
    }
    return a - b;
  });

  const sorted = indices.every((v, i) => v === i) ? table : table.take(indices);
  return sorted.withOrdering(tableOrdering(normalized));
}

/**
 * The row order `keys` sort by, up to the first key that ranks by a `values`
 * list or orders strings with `compareStrings`.
 */
function tableOrdering(keys: readonly NormalizedKey[]): TableOrderKey[] {
  const ordering: TableOrderKey[] = [];
  for (const key of keys) {
    if (key.ranks !== undefined || key.compareStrings !== undefined) {
      break;
    }
    ordering.push({
      column: key.column,
      direction: key.dir === 1 ? 'asc' : 'desc',
      nulls: key.nullsFirst ? 'first' : 'last',
    });
  }
  return ordering;
}

function compareCells(a: unknown, b: unknown, key: NormalizedKey): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) {
    return 0;
  }
  if (aNull) {
    return key.nullsFirst ? -1 : 1;
  }
  if (bNull) {
    return key.nullsFirst ? 1 : -1;
  }
  // NaN sorts to the end on ASC and the start on DESC, matching
  // ClickHouse's Float64 ordering. The default JS `<`/`>` comparators
  // return false for any NaN comparison, which would otherwise collapse
  // to a 0 result and leave NaN rows interleaved with sorted values
  // (or in original positions under the stable tie-break).
  const aNaN = typeof a === 'number' && Number.isNaN(a);
  const bNaN = typeof b === 'number' && Number.isNaN(b);
  if (aNaN && bNaN) {
    return 0;
  }
  if (aNaN) {
    return key.dir;
  }
  if (bNaN) {
    return -key.dir;
  }
  if (key.ranks) {
    const ar = key.ranks.get(a);
    const br = key.ranks.get(b);
    if (ar !== undefined && br !== undefined) {
      return (ar - br) * key.dir;
    }
    // One ranked, one not: the ranked value leads, whichever way we're sorting —
    // an unlisted value has no place in the vocabulary, so it trails it.
    if (ar !== undefined || br !== undefined) {
      return ar !== undefined ? -1 : 1;
    }
    // Neither is listed: fall through to their natural order.
  }
  if (key.compareStrings && typeof a === 'string' && typeof b === 'string') {
    return key.compareStrings(a, b) * key.dir;
  }
  const av = primitiveOrder(a);
  const bv = primitiveOrder(b);
  if (av < bv) {
    return -1 * key.dir;
  }
  if (av > bv) {
    return 1 * key.dir;
  }
  return 0;
}

function primitiveOrder(value: unknown): number | string | bigint {
  if (value instanceof Date) {
    return value.valueOf();
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  // Last-resort coercion; non-primitive ordering should be done via
  // a derive expression that materializes a sortable scalar.
  return String(value);
}
