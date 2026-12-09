import type { Column as ArrowColumn, DataType, Field } from '@uwdata/flechette';
import { tableFromColumns, Type } from '@uwdata/flechette';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { resolveCodecSpec } from '@noemata/table/value_codec.ts';
import type { TableMeta } from '@noemata/table/value_meta.ts';
import { nestedSidecarOf } from '@noemata/table/ops/nest.ts';
import { takeColumns } from '@noemata/table/ops/take_columns.ts';

/**
 * The element type of a native Arrow list (`List`/`LargeList`/
 * `FixedSizeList`), or `undefined` for any non-list type. Used both to
 * decide whether a column explodes and to type the exploded column;
 * shared with `nestTable`, whose nested column is a list of structs.
 */
export function listElementType(type: DataType): DataType | undefined {
  switch (type.typeId) {
    case Type.List:
    case Type.LargeList:
    case Type.FixedSizeList:
      return type.children[0].type;
    default:
      return undefined;
  }
}

/**
 * Expands array cells into separate rows and copies other column values from
 * each source row. Empty or null arrays produce no rows; scalar cells produce
 * one row.
 */
export function unnestTable(from: Table, column: string): Table {
  if (!from.hasColumn(column)) {
    throw new Error(`unnestTable: no column named "${column}"`);
  }

  const source = from.getChild(column);
  // A native list always holds an array per row (a typed array for
  // primitive elements, a plain array otherwise — so `Array.from`, not
  // `Array.isArray`, is the reliable read). Native lists are exploded from
  // their *physical* cells — a list-backed codec (the `table` codec's
  // list-of-structs) represents the whole list, not its elements, so its
  // logical value is bypassed here. Other columns carry logical values,
  // which may already be arrays (codec-decoded) or scalars to wrap as
  // singletons.
  const elementType = listElementType(source.type);
  const isList = elementType !== undefined;
  const physical = source.toArrow();

  const parentIndices: number[] = [];
  const elements: unknown[] = [];
  for (let i = 0; i < from.numRows; i += 1) {
    const cell = isList ? physical.at(i) : source.raw(i);
    if (cell == null) {
      continue;
    }
    const items = isList
      ? Array.from(cell as Iterable<unknown>)
      : Array.isArray(cell)
        ? cell
        : [cell];
    for (const item of items) {
      parentIndices.push(i);
      elements.push(item);
    }
  }

  // Build only the passthrough columns by index (the source column is
  // dropped first so it isn't materialised just to be discarded), then
  // splice the element column(s) back into its original position.
  const targetIndex = from.names.indexOf(column);
  const passthrough = takeColumns(from.drop([column]).toArrow(), parentIndices);

  // Opaque codec (nested-table) columns unpack to flat columns; every
  // other shape explodes to a single same-named element column.
  const opaque =
    source.meta.codec !== undefined && !resolveCodecSpec(source.meta.codec).codec.encode;
  const elementColumns: [string, ArrowColumn<unknown>][] = opaque
    ? unpackStructElements(column, from, elementType, elements as Record<string, unknown>[])
    : [
        [
          column,
          // A non-list codec column re-encodes elements through its codec
          // (heterogeneity-tolerant; the tag is restored via `columnMeta`
          // below). A native list keeps its declared element type; the
          // column's own type stands in for a singleton-wrapped scalar.
          source.meta.codec && !isList
            ? Column.fromArray(elements, undefined, source.meta).toArrow()
            : columnFromArrayWithBigIntExtraction(elements, elementType ?? source.type),
        ],
      ];

  const cols = [
    ...passthrough.slice(0, targetIndex),
    ...elementColumns,
    ...passthrough.slice(targetIndex),
  ];

  // An unpacked column disappears entirely — its meta (including the
  // opaque codec tag) must not survive onto anything — while the fields it
  // unpacks get their original column meta back from the `nested` sidecar
  // (formats, codecs, titles survive the nest round-trip).
  let columnMeta = from.columnMeta;
  let meta = from.meta;
  if (opaque) {
    const { [column]: dropped, ...rest } = from.columnMeta;
    const sidecar = dropped?.codec ? nestedSidecarOf(dropped.codec) : undefined;
    columnMeta = { ...rest, ...(sidecar?.columnMeta ?? {}) };
    meta = restoreNestedTimePointers(meta, sidecar?.meta.time);
  }

  return Table.fromArrow(tableFromColumns(cols)).withMeta(meta).withColumnMeta(columnMeta);
}

/**
 * Re-point the unnested table's time context at the columns the unpack
 * brought back. `nestTable` splits one context across the outer table and
 * the sidecar, each keeping the pointers its own columns can carry; both
 * halves describe the same rows and the same window, so a pointer the
 * outer table lacks is taken from the sidecar verbatim. A pointer whose
 * column the unpack did not restore is pruned by the {@link Table}
 * constructor.
 */
function restoreNestedTimePointers(meta: TableMeta, nested: TimeContext | undefined): TableMeta {
  const time = meta.time;
  if (time === undefined || nested === undefined) {
    return meta;
  }
  const buckets = time.buckets ?? nested.buckets;
  const timestampColumn = time.timestampColumn ?? nested.timestampColumn;
  if (buckets === time.buckets && timestampColumn === time.timestampColumn) {
    return meta;
  }
  return {
    ...meta,
    time: {
      ...time,
      ...(buckets && { buckets }),
      ...(timestampColumn !== undefined && { timestampColumn }),
    },
  };
}

/**
 * The unpack half of nested-table unnesting: one flat column per element
 * struct field, typed by the element schema, built from the exploded
 * struct cells. Refuses field names that collide with sibling columns —
 * `nestTable` can't produce such a table (keys are excluded from the
 * element), so a collision means a hand-assembled shape the caller must
 * rename first.
 */
function unpackStructElements(
  column: string,
  from: Table,
  elementType: DataType | undefined,
  elements: readonly Record<string, unknown>[],
): [string, ArrowColumn<unknown>][] {
  if (elementType === undefined || elementType.typeId !== Type.Struct) {
    throw new Error(`unnestTable: nested column "${column}" is not a list of structs`);
  }
  const fields: readonly Field[] = elementType.children;
  const siblings = new Set(from.names.filter((name) => name !== column));
  for (const field of fields) {
    if (siblings.has(field.name)) {
      throw new Error(
        `unnestTable: unpacking "${column}" would collide with existing column "${field.name}"`,
      );
    }
  }
  return fields.map((field) => [
    field.name,
    columnFromArrayWithBigIntExtraction(
      elements.map((element) => element[field.name]),
      field.type,
    ),
  ]);
}
