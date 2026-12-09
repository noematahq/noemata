import type { InMemoryScalar } from '@noemata/sql/plan/query_plan.ts';

const NEGATIVE_ZERO = Symbol('-0');

/**
 * Returns a `Map` or `Set` key for a grouping key or `count(DISTINCT …)` value.
 * When `signedZeros` is `'distinct'`, `-0` has its own key. All NaN values
 * share one key.
 */
export function inMemoryValueKey(
  value: InMemoryScalar,
  signedZeros: 'equal' | 'distinct',
): InMemoryScalar | typeof NEGATIVE_ZERO {
  return signedZeros === 'distinct' && Object.is(value, -0) ? NEGATIVE_ZERO : value;
}

const MIN_SAFE_INTEGER = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Returns the `Map` key of a join key cell, or `undefined` when the cell never
 * matches: NaN never matches, and NULL matches only for null-safe keys. An
 * integer has one `Map` key whether it is read as a number or a bigint: a
 * number within the safe integer range, otherwise a bigint.
 */
export function inMemoryJoinKey(value: InMemoryScalar, nullsEqual: boolean): unknown {
  if (value === null) {
    return nullsEqual ? null : undefined;
  }
  if (typeof value === 'bigint') {
    return value >= MIN_SAFE_INTEGER && value <= MAX_SAFE_INTEGER ? Number(value) : value;
  }
  if (typeof value === 'number') {
    if (value !== value) {
      return undefined;
    }
    return Number.isInteger(value) && !Number.isSafeInteger(value) ? BigInt(value) : value;
  }
  return value;
}
