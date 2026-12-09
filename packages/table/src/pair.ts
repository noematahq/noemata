import { field, struct, Type } from '@uwdata/flechette';
import type { DataType, StructType } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';

/** Struct field holding the primary reading of a paired metric. */
export const PAIR_FOREGROUND = 'foreground';

/** Struct field holding the comparison reading of a paired metric. */
export const PAIR_BACKGROUND = 'background';

/** Struct field holding a metric's whole-window reading. */
export const GRAIN_WINDOW = 'window';

/** Struct field holding a metric's per-bucket reading. */
export const GRAIN_SERIES = 'series';

/** Whether `type` is a two-field struct named exactly `[a, b]`, in that order. */
function isStructOf(type: DataType, a: string, b: string): type is StructType {
  if (type.typeId !== Type.Struct) {
    return false;
  }
  const names = type.children.map((child) => child.name);
  return names.length === 2 && names[0] === a && names[1] === b;
}

/**
 * Zip two columns into one two-field struct column, keeping the first's
 * metadata. Reads both by position over `rows`, padding a short read with
 * `null`.
 */
function packStruct(
  aName: string,
  a: Column,
  bName: string,
  b: Column,
  rows: number,
  meta = a.meta,
): Column {
  const type = struct([field(aName, a.type), field(bName, b.type)]);
  const values = new Array<unknown>(rows);
  for (let index = 0; index < rows; index += 1) {
    values[index] = {
      [aName]: index < a.length ? a.raw(index) : null,
      [bName]: index < b.length ? b.raw(index) : null,
    };
  }
  return rebuildColumn(values, type, meta);
}

/** Rebuild typed values into a column of `type`. */
function rebuildColumn(
  values: unknown[],
  type: DataType,
  meta: Column['meta'] | undefined,
): Column {
  return new Column(columnFromArrayWithBigIntExtraction(values, type), meta);
}

/** Split a two-field struct column into its two fields, each a plain column carrying the struct's metadata. */
function unpackStruct(column: Column, aName: string, bName: string): [Column, Column] {
  const [aField, bField] = (column.type as StructType).children;
  const rows = column.length;
  const a = new Array<unknown>(rows);
  const b = new Array<unknown>(rows);
  for (let index = 0; index < rows; index += 1) {
    const cell = column.raw(index) as Record<string, unknown> | null;
    a[index] = cell?.[aName] ?? null;
    b[index] = cell?.[bName] ?? null;
  }
  return [rebuildColumn(a, aField!.type, column.meta), rebuildColumn(b, bField!.type, column.meta)];
}

/**
 * Whether a column holds a **pair**: one metric measured two ways (this window
 * against the previous one, one metric against another), as an Arrow struct of
 * {@link PAIR_FOREGROUND} and {@link PAIR_BACKGROUND}.
 *
 * The shape is the contract. A consumer asks the type, not a naming convention
 * and not a metadata flag, so a paired metric keeps its authored name and any
 * struct of that shape reads as a pair.
 */
export function isPairType(type: DataType): type is StructType {
  return isStructOf(type, PAIR_FOREGROUND, PAIR_BACKGROUND);
}

/**
 * Pack a foreground and a background column into one pair column, keeping the
 * foreground's metadata.
 *
 * The two are zipped **by position**, so the i-th row of each has to be the same
 * bucket of its own window. `joinPairedQuery` establishes that before packing:
 * it completes each side's bucket grid, and the two windows share a duration and
 * a resolution, so the grids have the same length. `rows` pads a side that is
 * still short — a column shorter than the pair is nulled from there on rather
 * than sliding later rows onto the wrong background.
 *
 * What the background *means* is not recorded: whoever declared the comparison
 * already knows it, and a pair arriving from elsewhere (a ClickHouse
 * `Tuple(foreground …, background …)`) would carry nothing anyway — so a
 * caption is the consumer's to supply, not the column's to promise.
 */
export function pairColumn(
  foreground: Column,
  background: Column,
  rows: number = foreground.length,
): Column {
  return packStruct(PAIR_FOREGROUND, foreground, PAIR_BACKGROUND, background, rows);
}

/** The two halves of a pair column, each a plain column of the metric's own type. */
export interface UnpackedPair {
  foreground: Column;
  background: Column;
}

/**
 * Split a pair column into its two halves, or `undefined` when the column
 * isn't a pair.
 *
 * Consumers that hand a column onward to something which only understands
 * plain values — a plot channel, a formatter — unpack here rather than
 * teaching that layer about structs. Both halves inherit the pair's metadata,
 * since they are the same metric measured twice.
 */
export function unpackPair(column: Column): UnpackedPair | undefined {
  if (!isPairType(column.type)) {
    return undefined;
  }
  const [foreground, background] = unpackStruct(column, PAIR_FOREGROUND, PAIR_BACKGROUND);
  return { foreground, background };
}

/**
 * Whether a column holds a **grain struct**: one metric carried at both grains,
 * as an Arrow struct of {@link GRAIN_WINDOW} (the whole-window reading,
 * constant across rows) and {@link GRAIN_SERIES} (the per-bucket reading). Each
 * field is itself a plain value or a {@link isPairType pair}. This is what
 * `@expr/paired_query` emits for a bucketed metric, so a stat reads its
 * headline and its sparkline from one column.
 */
export function isGrainType(type: DataType): type is StructType {
  return isStructOf(type, GRAIN_WINDOW, GRAIN_SERIES);
}

/**
 * Pack a whole-window reading and a per-bucket series into one grain-struct
 * column of `rows` rows. The window reading is constant, so its row 0 is
 * broadcast to every row; the series varies per bucket.
 */
export function grainColumn(window: Column, series: Column, rows: number = series.length): Column {
  const windowValue = window.length === 0 ? null : window.raw(0);
  const broadcast = rebuildColumn(
    new Array<unknown>(rows).fill(windowValue),
    window.type,
    undefined,
  );
  return packStruct(GRAIN_WINDOW, broadcast, GRAIN_SERIES, series, rows, series.meta);
}

/** The two grains of a grain-struct column, or `undefined` when the column isn't one. */
export interface UnpackedGrain {
  /** The whole-window reading (constant); read its row 0 for the headline. */
  window: Column;
  /** The per-bucket reading. */
  series: Column;
}

export function unpackGrain(column: Column): UnpackedGrain | undefined {
  if (!isGrainType(column.type)) {
    return undefined;
  }
  const [window, series] = unpackStruct(column, GRAIN_WINDOW, GRAIN_SERIES);
  return { window, series };
}
