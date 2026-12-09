import { map as arrowMap, utf8 } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';

/**
 * The Arrow type a string map column carries: `Map(String, String)`.
 *
 * One value type is what a map holds, and string is where these values land —
 * an OTel collector writes attribute columns as `Map(String, String)`.
 */
const STRING_MAP_TYPE = arrowMap(utf8(), utf8());

/** One row's entries, in the order the column carries them. */
export type MapEntries = ReadonlyArray<readonly [string, string]>;

/**
 * Builds a string map column by layering `entries` over `base`, key by key.
 *
 * A later entry wins, and an entry that evaluates to null removes the key
 * rather than leaving the base's value in place: a projection sets an
 * attribute to null to say this row has none, not to defer to what it
 * layered over.
 */
export function mergeMapColumn(options: {
  base: Column | null;
  entries: ReadonlyMap<string, Column>;
  numRows: number;
}): Column<MapEntries> {
  const baseRows = options.base === null ? null : options.base.toArray();
  const overrides = [...options.entries].map(([name, column]) => [name, column.toArray()] as const);
  const rows: MapEntries[] = new Array(options.numRows);
  for (let row = 0; row < options.numRows; row += 1) {
    const merged = new Map<string, string>(readEntries(baseRows?.[row]));
    for (const [name, values] of overrides) {
      const value = values[row];
      if (value === null || value === undefined) {
        merged.delete(name);
      } else {
        merged.set(name, String(value));
      }
    }
    rows[row] = [...merged];
  }
  return Column.fromArray(rows, STRING_MAP_TYPE);
}

/**
 * One row of a map column as entry pairs. Flechette reads a `Map` column as
 * an array of `[key, value]` pairs, which is also what this module writes.
 */
export function readEntries(value: unknown): MapEntries {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) =>
    Array.isArray(entry) && entry.length === 2
      ? [[String(entry[0]), String(entry[1])] as const]
      : [],
  );
}
