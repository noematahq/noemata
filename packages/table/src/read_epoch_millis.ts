import type { DataType, IntType } from '@uwdata/flechette';
import { Type } from '@uwdata/flechette';

/**
 * Read one cell as epoch milliseconds, type-aware — the read-side companion
 * of `normalize_arrow_dates.ts`. Temporal columns are normalized to
 * millisecond timestamps there, so their numbers are epoch milliseconds. A
 * `uint32` column is a ClickHouse `DateTime` on the wire — bare epoch
 * seconds, indistinguishable from `UInt32` by type, but real epoch
 * milliseconds overflow 32 bits, so seconds is the only reading. Wider
 * numbers are epoch milliseconds, strings parse as dates, and `Date`
 * instances read directly. `type` is `null` for a value with no column (a
 * constant). Anything unreadable throws a `TypeError`.
 */
export function readEpochMillis(type: DataType | null, value: unknown): number {
  if (value === null || value === undefined) {
    throw new TypeError('a NULL value has no timestamp reading');
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      throw new TypeError(`${JSON.stringify(value)} does not parse as a date`);
    }
    return parsed;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    const millis = Number(value);
    if (!Number.isFinite(millis)) {
      throw new TypeError(`${String(value)} is not a finite timestamp`);
    }
    if (
      type !== null &&
      type.typeId === Type.Int &&
      (type as IntType).bitWidth === 32 &&
      !(type as IntType).signed
    ) {
      return millis * 1000;
    }
    return millis;
  }
  throw new TypeError(`a ${typeof value} value is not a timestamp, epoch value, or date string`);
}
