import type { Column as ArrowColumn } from '@uwdata/flechette';
import { stringify } from '@noemata/std/stringify.ts';

/**
 * A `Map` / `Set` key identifying one row's key tuple, for callers whose
 * key columns all come from **one table** — `dedupeTable` and
 * `groupbyTable`. Nulls are their own bucket (`GROUP BY` / `DISTINCT`
 * semantics).
 *
 * A single key column returns its cell as the key directly: a `Map`
 * already separates `1` from `'1'` by SameValueZero, and one Arrow
 * column is type-homogeneous, so at arity 1 nothing has to be tagged to
 * keep kinds apart. Comparing keys across two *different* columns needs
 * {@link taggedRowKey} instead.
 *
 * Multi-column tuples tag every cell, because position `k` of the tuple
 * is a different column from position `k+1`.
 */
export function rowKey(cols: readonly ArrowColumn<unknown>[], rowIndex: number): unknown {
  if (cols.length === 1) {
    return cellKey(cols[0].at(rowIndex));
  }
  return taggedRowKey(cols, rowIndex);
}

/**
 * A `Map` key that is comparable **across tables**: every cell carries
 * its kind, at every arity.
 *
 * `joinLeftTable` needs this — it indexes the right table's key columns
 * and probes with the left table's, so position `k` is two independent
 * columns that may hold different kinds. Untagged, a `Struct` cell
 * `{a: 1}` and a `Utf8` cell `'{"a":1}'` both key as the same string and
 * the join matches rows it must not.
 *
 * Each cell is length-prefixed so a cell's own payload can never be read
 * as a cell boundary (`['a', 'b']` and `['a…b']` stay distinct).
 */
export function taggedRowKey(cols: readonly ArrowColumn<unknown>[], rowIndex: number): string {
  let key = '';
  for (let k = 0; k < cols.length; k += 1) {
    const cell = taggedCell(cols[k].at(rowIndex));
    key += `${cell.length}:${cell}`;
  }
  return key;
}

/**
 * Normalize a cell to something with useful `Map` identity: `undefined`
 * folds into `null` so the two share a bucket, a `Date` keys by its
 * instant rather than by instance, and any other object by its stable
 * serialization. Primitives are already their own key.
 *
 * Only sound when every key being compared comes from the same column —
 * the untagged forms overlap across kinds (a `Date` and a number with
 * the same epoch; an object and the string of its serialization).
 */
function cellKey(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.valueOf();
  }
  return stringify(value);
}

/** One cell as a kind-tagged string, for tuples that have to concatenate. */
function taggedCell(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return `s${value}`;
    case 'number':
      return `n${value}`;
    case 'bigint':
      return `i${value}`;
    case 'boolean':
      return `b${value}`;
    case 'undefined':
      return '?';
  }
  if (value === null) {
    return '?';
  }
  if (value instanceof Date) {
    return `d${value.valueOf()}`;
  }
  return `o${stringify(value)}`;
}
