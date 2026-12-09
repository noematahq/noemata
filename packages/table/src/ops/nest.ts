import type { Column as ArrowColumn, DataType, Field } from '@uwdata/flechette';
import { field, list, struct, tableFromColumns, Type } from '@uwdata/flechette';
import { carryTimeMeta } from '@noemata/table/time_context.ts';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnCodecSpec } from '@noemata/table/value_codec.ts';
import type { ColumnMeta, NestedTableMeta } from '@noemata/table/value_meta.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';
import { listElementType } from '@noemata/table/ops/unnest.ts';

/** The `table` codec's sidecar from a codec spec, or `undefined` for any other codec. */
export function nestedSidecarOf(spec: ColumnCodecSpec): NestedTableMeta | undefined {
  return typeof spec === 'object' && 'table' in spec ? spec.table : undefined;
}

/**
 * Nest a table by key columns (tidyr `nest`; the inverse of
 * {@link import("./unnest.ts").unnestTable}): one output row per distinct
 * key tuple, carrying the key column(s) plus `into` — a list-of-structs
 * column holding that group's remaining rows as a sub-table value.
 *
 * - Group identity and order follow {@link groupbyTable}: null keys form
 *   their own group (SQL `GROUP BY` semantics), and groups appear in the
 *   order their first row appears in the source.
 * - The nested element type is built from the source's non-key Arrow
 *   fields, so the physical schema round-trips exactly. Codec columns nest
 *   as their *physical* values — the codec tag does not carry into the
 *   struct.
 * - The `into` column carries the `table` codec, so every read boundary
 *   (`toRecords`, row contexts, `@expr/get`, …) materializes each cell as
 *   a typed {@link Table} via {@link nestedCellTable} — including physical
 *   nulls from an unmatched left join, which read as a zero-row table.
 */
export function nestTable(from: Table, by: readonly string[], into: string): Table {
  if (by.length === 0) {
    throw new Error('nestTable: at least one key column is required');
  }
  for (const key of by) {
    if (!from.hasColumn(key)) {
      throw new Error(`nestTable: no column named "${key}"`);
    }
  }
  const keySet = new Set(by);
  if (keySet.size !== by.length) {
    throw new Error('nestTable: duplicate key column in "by"');
  }
  if (keySet.has(into)) {
    throw new Error(`nestTable: "into" column "${into}" collides with a key column`);
  }
  const nestedFields = from.fields().filter((f) => !keySet.has(f.name));
  if (nestedFields.length === 0) {
    throw new Error('nestTable: no columns to nest — every column is a key');
  }
  for (const f of nestedFields) {
    // Arrow `Null` (an all-null SELECT NULL AS x, or an inline column with
    // no non-null value) has no write path in flechette's struct builder —
    // refuse with the column named instead of throwing from deep inside it.
    if (f.type.typeId === Type.Null) {
      throw new Error(
        `nestTable: column "${f.name}" has no data type (every value is null) — ` +
          `exclude it before nesting`,
      );
    }
  }

  const grouped = groupbyTable(from, by);
  const nestedCols = nestedFields.map((f) => from.getChild(f.name).toArrow());

  // Physical values throughout (same contract as joinLeft): the struct
  // fields keep the source columns' Arrow types verbatim.
  const groupRows = grouped.groups.map((group) =>
    Array.from(group.indices, (i) =>
      Object.fromEntries(nestedFields.map((f, c) => [f.name, nestedCols[c].at(i)])),
    ),
  );

  const elementType = struct(nestedFields.map((f) => field(f.name, f.type)));
  const outCols: [string, ArrowColumn<unknown>][] = by.map((key, k) => [
    key,
    columnFromArrayWithBigIntExtraction(
      grouped.groups.map((group) => group.key[k]),
      from.getChild(key).type,
    ),
  ]);
  outCols.push([into, columnFromArrayWithBigIntExtraction(groupRows, list(elementType))]);

  const columnMeta: Record<string, ColumnMeta> = {};
  for (const key of by) {
    const meta = from.columnMeta[key];
    if (meta) {
      columnMeta[key] = meta;
    }
  }
  // The sidecar: the physical struct can't carry table/column meta, so the
  // nested column keeps the source's meta plus the nested fields' column
  // meta — restored onto every decoded sub-table (and by `unnestTable`'s
  // unpack onto the flat columns). Its time-context pointers are carried
  // against the nested fields, since those are the sub-tables' columns; the
  // outer table's own pointers are pruned against `outCols` by the `Table`
  // constructor.
  const nestedColumnMeta: Record<string, ColumnMeta> = {};
  for (const f of nestedFields) {
    const meta = from.columnMeta[f.name];
    if (meta) {
      nestedColumnMeta[f.name] = meta;
    }
  }
  columnMeta[into] = {
    codec: {
      table: {
        meta: carryTimeMeta(from.meta, { columns: nestedFields.map((f) => f.name) }),
        columnMeta: nestedColumnMeta,
      },
    },
  };

  return Table.fromArrow(tableFromColumns(outCols)).withMeta(from.meta).withColumnMeta(columnMeta);
}

/**
 * Lift one cell of a nested column into a typed {@link Table} — the
 * `table` codec's decode. `type` is the nested column's *physical* Arrow
 * type — a list of structs — so the sub-table's columns are built with the
 * element's own field types and temporal/numeric typing survives the
 * round-trip. The `sidecar` ({@link NestedTableMeta}, the `table` codec's
 * own config in the {@link ColumnCodecSpec}) restores the source table's
 * meta and the fields' column meta — codecs decode again, formats and
 * provenance survive. A
 * `null`/`undefined` cell (an unmatched left join) or an empty list lifts
 * to a zero-row table with the same columns.
 */
export function nestedCellTable(type: DataType, cell: unknown, sidecar?: NestedTableMeta): Table {
  const elementType = listElementType(type);
  if (elementType === undefined || elementType.typeId !== Type.Struct) {
    throw new Error('nestedCellTable: column type is not a list of structs');
  }
  const fields: readonly Field[] = elementType.children ?? [];
  const rows = cell == null ? [] : Array.from(cell as Iterable<Record<string, unknown>>);
  const table = Table.fromArrow(
    tableFromColumns(
      fields.map((f) => [
        f.name,
        columnFromArrayWithBigIntExtraction(
          rows.map((row) => row[f.name]),
          f.type,
        ),
      ]),
    ),
  );
  if (!sidecar) {
    return table;
  }
  return table.withMeta(sidecar.meta).withColumnMeta(sidecar.columnMeta);
}
