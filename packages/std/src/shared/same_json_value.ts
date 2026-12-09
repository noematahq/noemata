import { isPlainObject } from './is_plain_object.ts';

/**
 * Whether `a` and `b` hold the same JSON data: equal primitives, arrays of the
 * same values, and plain objects with the same keys in the same order and the
 * same values. Other objects, such as dates, are the same only when identical.
 * Values reported as the same have the same `JSON.stringify` text; values with
 * the same text can still differ, such as `NaN` and `null`.
 */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let index = 0; index < a.length; index++) {
      if (!sameJsonValue(a[index], b[index])) {
        return false;
      }
    }
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) {
    return false;
  }
  const keys = Object.keys(a);
  const otherKeys = Object.keys(b);
  if (keys.length !== otherKeys.length) {
    return false;
  }
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    if (key !== otherKeys[index] || !sameJsonValue(a[key], b[key])) {
      return false;
    }
  }
  return true;
}
