import {
  binary,
  dictionary,
  int32,
  largeBinary,
  largeUtf8,
  Type,
  utf8,
  type Column as ArrowColumn,
  type DataType,
} from '@uwdata/flechette';
import type { QueryColumnIdentifierText } from '@noemata/sql/query_fragment.ts';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';
import { rowKey } from '@noemata/table/ops/_row_key.ts';
import { dictionaryValueType, resolveCodecSpec } from '@noemata/table/value_codec.ts';
import type { DensifyFillValue } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import { bucketGrid, scaffoldColumns } from '../../../../time/time_context.ts';

/** Maximum number of cells in the generated grid. */
const MAX_GRID_CELLS = 10_000_000;

/** Maximum number of buckets to generate. */
const MAX_GRID_BUCKETS = 50_000;

/** Arrow types whose cells a numeric fill can be written into. */
const NUMERIC_TYPE_IDS: ReadonlySet<number> = new Set([Type.Int, Type.Float, Type.Decimal]);

/** Completes the `along × by` grid and fills unmatched cells without changing existing values. */
export function densify(
  from: Table,
  {
    along,
    by,
    fill,
  }: {
    along: QueryColumnIdentifierText;
    by: readonly QueryColumnIdentifierText[];
    fill: DensifyFillValue;
  },
): Table {
  validateDensifyColumns(from, along, by);
  const names = from.names;
  if (from.numRows === 0) {
    return from;
  }

  const universe = alongUniverse(from, along, alongGrid(from, along));
  if (by.length === 0 && universe.added === 0) {
    return from;
  }

  const metricColumns = names.filter((name) => !by.includes(name) && name !== along);
  for (const name of metricColumns) {
    const codecSpec = from.columnMeta[name]?.codec;
    if (codecSpec && !resolveCodecSpec(codecSpec).codec.encode) {
      throw new Error(
        `densify: column "${name}" holds nested tables and cannot be filled — ` +
          `densify the flat series before @expr/nest, or unnest it first`,
      );
    }
  }

  return expandDenseGrid({
    source: from,
    along,
    by,
    metricColumns,
    fillFor: fillValues(from, fill),
    universe,
  });
}

/** Validate column names without reading source values or constructing Arrow readers. */
export function validateDensifyColumns(from: Table, along: string, by: readonly string[]): void {
  const names = from.names;
  if (!names.includes(along)) {
    throw new Error(`densify: axis column "${along}" not found in table`);
  }

  by.forEach((col) => {
    if (!names.includes(col)) {
      throw new Error(`Grouping column ${col} not found in table`);
    }
    // The grid gives `along` its own column and one column per group
    // key; the same name in both would emit two columns that shadow
    // each other, and the axis would no longer read as ascending.
    if (col === along) {
      throw new Error(
        `densify: grouping column "${col}" is also the \`along\` axis — ` +
          `a series cannot be grouped by the axis it is expanded along`,
      );
    }
  });
}

/**
 * The value each column takes in an inserted row.
 *
 * A numeric fill can only mean something in a numeric column, so a string or a
 * struct takes `null` — writing `0` into one produced a column of mixed kinds
 * that failed the whole panel on its way to the database. Query scaffolding
 * (the injected `_time_*` scalars, and the columns the table's own context
 * points at) is exempt for the same reason it exists: those cells describe the
 * query, not a measurement, and an inserted row was never measured.
 */
function fillValues(from: Table, fill: DensifyFillValue): (name: string) => DensifyFillValue {
  const scaffold = scaffoldColumns(from);
  return (name: string): DensifyFillValue => {
    if (fill === null || scaffold.has(name)) {
      return null;
    }
    // A dictionary column (ClickHouse `LowCardinality`) is numeric when its values are.
    return NUMERIC_TYPE_IDS.has(dictionaryValueType(from.getChild(name).type).typeId) ? fill : null;
  };
}

/**
 * The bucket starts the table's own grid covers, when `along` is the column its
 * time context buckets on. `undefined` when there is no such grid to complete,
 * and the rows carry the only axis values:
 *
 * - the table is not bucketed, or is bucketed on another column;
 * - the column under the pointer is no longer temporal — the pointers are
 *   names, so a query may have re-aliased something else onto it;
 * - the grid is wider than {@link MAX_GRID_BUCKETS}.
 */
function alongGrid(table: Table, along: string): ArrayLike<number> | undefined {
  const time = table.meta.time;
  if (time === undefined || time.buckets?.column !== along) {
    return undefined;
  }
  if (table.fields().find((field) => field.name === along)?.type.typeId !== Type.Timestamp) {
    return undefined;
  }
  const grid = bucketGrid(time);
  return grid !== undefined && grid.length <= MAX_GRID_BUCKETS ? grid : undefined;
}

/**
 * Materialize the `along × by` grid, filled from the source rows.
 *
 * Output rows are `along`-major: every group appears once per `along`
 * value, `along` ascending, groups in first-seen order; columns keep
 * the source's order. A grid cell matched by several rows emits one
 * output row each, in source order, and a row the axis cannot place —
 * its `along` cell is null — follows the grid verbatim.
 *
 * Only the cells of a grid slot no row matched take `fill`; every cell
 * a row carries is copied as it stands.
 *
 * Built one column at a time by gathering from the source columns,
 * because the grid is an order of magnitude larger than its input
 * (100 buckets × 1762 series from 8170 rows, in the worst case we
 * measure). A `cross`/`joinLeft`/`map`/`orderby` chain over the same
 * shape re-encodes every output cell once per step, and decodes each
 * string cell again on the way in — here each source cell is read
 * once and each output cell written once.
 */
function expandDenseGrid({
  source,
  along,
  by,
  metricColumns,
  fillFor,
  universe,
}: {
  source: Table;
  along: QueryColumnIdentifierText;
  by: readonly QueryColumnIdentifierText[];
  metricColumns: readonly string[];
  fillFor: (name: string) => DensifyFillValue;
  universe: AlongUniverse;
}): Table {
  const columnMeta = source.columnMeta;
  const alongArrow = universe.column;
  const alongType = alongArrow.type;
  const alongValues = alongArrow.toArray();
  const numAlong = alongArrow.length;

  // `groupby` yields the same buckets in the same order as `dedupe`
  // (both key on `rowKey`, insertion-ordered), and hands back
  // each group's source rows — which is exactly the join we'd
  // otherwise build a hash index for. An ungrouped densify is one
  // implicit series holding every row, so the grid is the axis alone.
  const groups = by.length === 0 ? [soleGroup(source.numRows)] : groupbyTable(source, by).groups;
  const numGroups = groups.length;

  // The grid is the product of two cardinalities the caller doesn't
  // control, so bound it before allocating: grouping by a near-unique
  // column (a trace or user id) would otherwise commit gigabytes and
  // die as an out-of-memory or a bare `RangeError` naming neither
  // densify nor the column that caused it.
  if (numAlong * numGroups > MAX_GRID_CELLS) {
    const shape = by.length === 0 ? `${numAlong} rows` : `${numAlong} × ${numGroups} rows`;
    const remedy =
      by.length === 0
        ? 'narrow the time range'
        : `group by a lower-cardinality column than ${by.join(', ')}, or narrow the time range`;
    throw new Error(
      `densify: the ${[along, ...by].join(' × ')} grid would build ${shape}, ` +
        `over the ${MAX_GRID_CELLS} cell limit — ${remedy}`,
    );
  }

  const alongPos = new Map<unknown, number>();
  for (let t = 0; t < numAlong; t += 1) {
    alongPos.set(rowKey([alongArrow], t), t);
  }

  // One source row per grid cell in the common case; `extraRows` holds
  // the rest when a cell is matched more than once (each match is its
  // own output row, as a left join would emit). `unplaced` collects the
  // rows with no axis value to sit at, which follow the grid.
  const cellRow = new Int32Array(numAlong * numGroups).fill(-1);
  const extraRows = new Map<number, number[]>();
  let extraCount = 0;
  const unplaced: number[] = [];

  const sourceAlongArrow = source.getChild(along).toArrow();
  for (let g = 0; g < numGroups; g += 1) {
    const indices = groups[g].indices;
    for (let i = 0; i < indices.length; i += 1) {
      const row = indices[i];
      // A row with no `along` value has no column of the grid to sit in.
      // It still holds measurements, so it is carried through rather than
      // collapsed onto a bucket it was never measured at.
      const t = alongPos.get(rowKey([sourceAlongArrow], row));
      if (t === undefined) {
        unplaced.push(row);
        continue;
      }
      const cell = t * numGroups + g;
      if (cellRow[cell] === -1) {
        cellRow[cell] = row;
        continue;
      }
      const extra = extraRows.get(cell);
      if (extra) {
        extra.push(row);
      } else {
        extraRows.set(cell, [row]);
      }
      extraCount += 1;
    }
  }
  unplaced.sort((left, right) => left - right);

  // Walk the grid in output order once, recording where each output row reads
  // from: which `along` value, which group, which source row. A `-1` axis or
  // group index marks a row the grid could not place, which reads both from its
  // own source row instead.
  const numRows = numAlong * numGroups + extraCount + unplaced.length;
  const alongOf = new Int32Array(numRows);
  const groupOf = new Int32Array(numRows);
  const sourceOf = new Int32Array(numRows);
  let out = 0;
  for (let t = 0; t < numAlong; t += 1) {
    for (let g = 0; g < numGroups; g += 1) {
      const cell = t * numGroups + g;
      alongOf[out] = t;
      groupOf[out] = g;
      sourceOf[out] = cellRow[cell];
      out += 1;
      const extra = extraRows.get(cell);
      if (extra) {
        for (const row of extra) {
          alongOf[out] = t;
          groupOf[out] = g;
          sourceOf[out] = row;
          out += 1;
        }
      }
    }
  }
  for (const row of unplaced) {
    alongOf[out] = -1;
    groupOf[out] = -1;
    sourceOf[out] = row;
    out += 1;
  }

  const built = new Map<string, Column>();

  const alongOut: unknown[] = new Array(numRows);
  for (let i = 0; i < numRows; i += 1) {
    alongOut[i] = alongOf[i] === -1 ? sourceAlongArrow.at(sourceOf[i]) : alongValues[alongOf[i]];
  }
  built.set(
    along,
    new Column(columnFromArrayWithBigIntExtraction(alongOut, alongType), columnMeta[along]),
  );

  by.forEach((name, keyIndex) => {
    const sourceKeys = source.getChild(name).toArrow();
    const keyType = groupColumnType(sourceKeys.type);
    const values: unknown[] = new Array(numRows);
    for (let i = 0; i < numRows; i += 1) {
      values[i] = groupOf[i] === -1 ? sourceKeys.at(sourceOf[i]) : groups[groupOf[i]].key[keyIndex];
    }
    built.set(
      name,
      new Column(columnFromArrayWithBigIntExtraction(values, keyType), columnMeta[name]),
    );
  });

  for (const name of metricColumns) {
    const column = source.getChild(name).toArrow();
    const values = gatherMetricValues(column, sourceOf, fillFor(name));
    built.set(
      name,
      new Column(columnFromArrayWithBigIntExtraction(values, column.type), columnMeta[name]),
    );
  }

  // Emitted in the source's own order: every column is the axis, a group key, or
  // a metric, so the map is total over the schema it was built from.
  const columns = source.names.map((name): [string, Column] => [name, built.get(name)!]);
  return Table.fromColumns(columns, source.meta);
}

/** The one implicit series an ungrouped densify expands: every row belongs to it. */
function soleGroup(numRows: number): { key: readonly unknown[]; indices: Int32Array } {
  const indices = new Int32Array(numRows);
  for (let i = 0; i < numRows; i += 1) {
    indices[i] = i;
  }
  return { key: [], indices };
}

/** The axis values an expansion covers, and how many of them the grid supplied. */
interface AlongUniverse {
  column: ArrowColumn<unknown>;
  /** Grid buckets the rows did not already carry. `0` means the rows were dense. */
  added: number;
}

/**
 * The `along` values the output covers: the rows' own distinct values in
 * ascending order, with every bucket of `grid` they are missing merged in. A row
 * value the grid does not carry keeps its place — a bucket the query returned is
 * never dropped for sitting outside the window.
 *
 * Null is not an axis position, so it is left out and the rows carrying it pass
 * through the expansion instead. Merging is numeric because `grid` only reaches
 * here for a `Timestamp` axis, whose cells decode to epoch milliseconds.
 */
function alongUniverse(
  source: Table,
  along: string,
  grid: ArrayLike<number> | undefined,
): AlongUniverse {
  const distinct = source.select([along]).dedupe().orderby([along]);
  const arrow = distinct.getChild(along).toArrow();
  const rowValues: unknown[] = Array.from(arrow.toArray());
  const present = new Set(rowValues);
  const positions = rowValues.filter((value) => value !== null && value !== undefined);
  const merged: number[] = [];
  if (grid !== undefined) {
    for (let i = 0; i < grid.length; i += 1) {
      const start = grid[i];
      if (!present.has(start)) {
        merged.push(start);
      }
    }
  }
  if (merged.length === 0) {
    return {
      column:
        positions.length === rowValues.length
          ? arrow
          : columnFromArrayWithBigIntExtraction(positions, arrow.type),
      added: 0,
    };
  }
  const values = [...positions, ...merged].sort((a, b) => Number(a) - Number(b));
  return {
    column: columnFromArrayWithBigIntExtraction(values, arrow.type),
    added: merged.length,
  };
}

/**
 * Variable-width Arrow values, where repeating a cell repeats its bytes,
 * mapped to a constructor for a *fresh* value type.
 *
 * The View variants are absent on purpose: Flechette has no builder for
 * them, so naming them here would advertise an encoding it cannot
 * produce.
 */
const DICTIONARY_VALUE_TYPES: ReadonlyMap<number, () => DataType> = new Map<number, () => DataType>(
  [
    [Type.Utf8, utf8],
    [Type.LargeUtf8, largeUtf8],
    [Type.Binary, binary],
    [Type.LargeBinary, largeBinary],
  ],
);

/**
 * The Arrow type to materialize a group column with.
 *
 * A grid's group column holds one distinct value per group, repeated
 * once per `along` bucket, so a dictionary is its honest encoding: it
 * stores each distinct value once and is far cheaper to build, to read
 * back, and to serialize as an external table.
 *
 * The value type is a fresh instance rather than the source column's:
 * `tableToIPC` keys dictionary ids by value-type object identity, so two
 * group columns sharing one `DataType` instance would collapse onto a
 * single dictionary id and emit a schema that cannot be decoded.
 *
 * Fixed-width cells are already cheap to repeat and are left alone, and
 * a source that is already a dictionary keeps its encoding. Row-
 * selecting ops rebuild with the column's own type, so the encoding
 * survives them — each rebuild still walks every row, so it bounds the
 * bytes rather than making a `take` proportional to the distinct count.
 */
function groupColumnType(type: DataType): DataType {
  if (type.typeId === Type.Dictionary) {
    return type;
  }
  const valueType = DICTIONARY_VALUE_TYPES.get(type.typeId);
  return valueType ? dictionary(valueType(), int32()) : type;
}

/**
 * One metric column's values for the output rows: `sourceRows[i]` is the row
 * each output row reads, `-1` where no row matched the grid slot. Only those
 * slots take `fill`; a cell a row carries is copied as it stands, a NULL
 * included.
 *
 * Read and written as the column stores them, so a tagged column
 * (`@expr/json_parse`) moves its bytes without decoding one. That is what keeps
 * a payload the tag does not fit — a row whose JSON is not JSON — from failing
 * the frame when nothing asked to read it. A fill is `null` in such a column
 * anyway: only a numeric column takes the numeric fill.
 *
 * The rebuild keeps the source column's Arrow type for the same reason.
 * Re-inferring it from the values would retype whatever the fill touched: a
 * timestamp column read back as a float (breaking the shift that re-bases a
 * comparison series), and a column filled all the way down as `Null`.
 */
function gatherMetricValues(
  column: ArrowColumn<unknown>,
  sourceRows: Int32Array,
  fill: DensifyFillValue,
): unknown[] | Float64Array {
  const source = column.toArray();
  // Preserve typed numeric columns when no unmatched row needs a null fill.
  // Float64Array represents every non-bigint numeric typed-array value exactly.
  const numRows = sourceRows.length;
  if (isNumberArray(source) && (fill !== null || !sourceRows.includes(-1))) {
    const values = new Float64Array(numRows);
    for (let i = 0; i < numRows; i += 1) {
      const row = sourceRows[i];
      // Only a non-null fill reaches an unmatched slot on this path.
      values[i] = row === -1 ? (fill ?? 0) : source[row];
    }
    return values;
  }
  const values: unknown[] = new Array(numRows);
  for (let i = 0; i < numRows; i += 1) {
    const row = sourceRows[i];
    values[i] = row === -1 ? fill : source[row];
  }
  return values;
}

/** Whether `values` is a typed array of numbers: any typed array except the bigint ones. */
function isNumberArray(values: unknown): values is ArrayLike<number> {
  return (
    ArrayBuffer.isView(values) &&
    !(values instanceof DataView) &&
    !(values instanceof BigInt64Array) &&
    !(values instanceof BigUint64Array)
  );
}
