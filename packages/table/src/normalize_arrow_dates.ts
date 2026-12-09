import type { Batch, DataType, Field, Table } from '@uwdata/flechette';
import {
  batchType,
  Column,
  DateUnit,
  tableFromColumns,
  timestamp,
  TimeUnit,
  Type,
} from '@uwdata/flechette';

const TWO_32 = 4_294_967_296;
const DAY_MS = 86_400_000;

/**
 * Normalize all date-like Arrow columns to a single representation:
 * `Timestamp[MILLISECOND]`, whose cells read as epoch-millisecond
 * numbers. Any `Timestamp` column whose unit is not millisecond, and any
 * `Date` column, is rebuilt; other columns pass through unchanged, and
 * a rebuilt column keeps its timezone. Sub-millisecond values truncate
 * toward zero.
 *
 * Downstream consumers rely on this single Arrow type for temporal
 * columns regardless of the source column's precision (`DateTime`,
 * `DateTime64(N)`, `Date`); the in-memory executor, for one, builds its
 * temporal outputs as millisecond columns. A rebuilt column keeps the
 * source's record batches and null bitmaps, so the table's batch layout
 * stays aligned, and its values are converted from the raw integers.
 */
export function normalizeArrowDates(table: Table): Table {
  const fields = table.schema.fields;
  if (!hasNonMsTemporal(fields)) {
    return table;
  }
  return tableFromColumns(
    fields.map((field): [string, Column<unknown>] => {
      const column = table.getChild(field.name);
      return [
        field.name,
        isNonMsTemporal(field.type) ? toMilliseconds(column, field.type) : column,
      ];
    }),
  );
}

/** A millisecond timestamp column over the same record batches as `column`. */
function toMilliseconds(column: Column<unknown>, source: DataType): Column<unknown> {
  const type = timestamp(TimeUnit.MILLISECOND, sourceTimezone(source));
  const MillisecondBatch: new (options: ConstructorParameters<typeof Batch>[0]) => Batch<unknown> =
    batchType(type);
  return new Column(
    column.data.map(
      (batch) =>
        new MillisecondBatch({
          length: batch.length,
          nullCount: batch.nullCount,
          type,
          validity: batch.validity,
          values: millisecondValues(batch, source),
        }),
    ),
    type,
  );
}

/** The batch's values as epoch milliseconds, one 64-bit integer per row, nulls included. */
function millisecondValues(batch: Batch<unknown>, source: DataType): BigInt64Array {
  const { values, length } = batch;
  if (source.typeId === Type.Date && source.unit === DateUnit.DAY) {
    if (!(values instanceof Int32Array)) {
      throw new TypeError('A Date32 batch stores its days as 32-bit integers');
    }
    return scaleDays(values, length);
  }
  if (!(values instanceof BigInt64Array)) {
    throw new TypeError('A 64-bit temporal batch stores its values as BigInt64Array');
  }
  if (source.typeId !== Type.Timestamp) {
    // `Date64` already counts milliseconds.
    return values;
  }
  switch (source.unit) {
    case TimeUnit.SECOND:
      return multiplyInt64(values, length, 1_000);
    case TimeUnit.MICROSECOND:
      return divideInt64(values, length, 1_000);
    default:
      return divideInt64(values, length, 1_000_000);
  }
}

/**
 * Truncating division of 64-bit integers by `divisor` without a BigInt per
 * row. Each value splits into 32-bit halves, and `2^32 = whole * divisor +
 * rest` keeps every intermediate an exact double: `value / divisor` is
 * `high * whole + (high * rest + low) / divisor`. A quotient outside the
 * safe-integer range falls back to BigInt division.
 */
function divideInt64(values: BigInt64Array, length: number, divisor: number): BigInt64Array {
  const whole = Math.floor(TWO_32 / divisor);
  const rest = TWO_32 - whole * divisor;
  const halves = new Int32Array(values.buffer, values.byteOffset, length * 2);
  const out = new BigInt64Array(length);
  const outHalves = new Int32Array(out.buffer);
  for (let row = 0; row < length; row += 1) {
    const low = halves[2 * row]! >>> 0;
    const high = halves[2 * row + 1]!;
    const remainder = high * rest + low;
    const floored = Math.floor(remainder / divisor);
    // The floor of the full quotient; a negative value with a remainder
    // truncates one step toward zero.
    let quotient = high * whole + floored;
    if (high < 0 && remainder !== floored * divisor) {
      quotient += 1;
    }
    if (Number.isSafeInteger(quotient)) {
      writeInt64(outHalves, row, quotient);
    } else {
      out[row] = values[row]! / BigInt(divisor);
    }
  }
  return out;
}

/** Multiply 64-bit integers by `factor`, falling back to BigInt outside the safe-integer range. */
function multiplyInt64(values: BigInt64Array, length: number, factor: number): BigInt64Array {
  const halves = new Int32Array(values.buffer, values.byteOffset, length * 2);
  const out = new BigInt64Array(length);
  const outHalves = new Int32Array(out.buffer);
  for (let row = 0; row < length; row += 1) {
    const value = halves[2 * row + 1]! * TWO_32 + (halves[2 * row]! >>> 0);
    const product = value * factor;
    if (Number.isSafeInteger(value) && Number.isSafeInteger(product)) {
      writeInt64(outHalves, row, product);
    } else {
      out[row] = values[row]! * BigInt(factor);
    }
  }
  return out;
}

/** Epoch days to epoch milliseconds. */
function scaleDays(days: Int32Array, length: number): BigInt64Array {
  const out = new BigInt64Array(length);
  const outHalves = new Int32Array(out.buffer);
  for (let row = 0; row < length; row += 1) {
    const milliseconds = days[row]! * DAY_MS;
    if (Number.isSafeInteger(milliseconds)) {
      writeInt64(outHalves, row, milliseconds);
    } else {
      out[row] = BigInt(days[row]!) * BigInt(DAY_MS);
    }
  }
  return out;
}

/**
 * Store a safe integer as a 64-bit integer through its 32-bit halves, low
 * half first: the little-endian layout Arrow buffers and typed arrays share.
 */
function writeInt64(halves: Int32Array, row: number, value: number): void {
  const high = Math.floor(value / TWO_32);
  halves[2 * row] = value - high * TWO_32;
  halves[2 * row + 1] = high;
}

/**
 * The zone a temporal column is meant to be read in, which the rebuild
 * has to carry over. Arrow stores a zoned timestamp as a UTC instant
 * plus this name, so dropping it doesn't move the value — it loses the
 * column's own statement of how to display it, and a `DateTime64(3,
 * 'Europe/Amsterdam')` read out of ClickHouse would come back zoneless.
 * `Date32` / `Date64` are zone-naive and have none.
 */
function sourceTimezone(type: DataType): string | null {
  return type.typeId === Type.Timestamp ? (type.timezone ?? null) : null;
}

/** Whether any field is a `Date` or a `Timestamp` with a non-millisecond unit. */
function hasNonMsTemporal(fields: readonly Field[]): boolean {
  for (let index = 0; index < fields.length; index += 1) {
    if (isNonMsTemporal(fields[index]!.type)) {
      return true;
    }
  }
  return false;
}

function isNonMsTemporal(type: DataType): boolean {
  return (
    type.typeId === Type.Date ||
    (type.typeId === Type.Timestamp && type.unit !== TimeUnit.MILLISECOND)
  );
}
