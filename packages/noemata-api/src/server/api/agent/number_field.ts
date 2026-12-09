import { isPlainObject } from '@noemata/std/is_plain_object.ts';

/** Returns the number stored under `field` in a parsed JSON value, or 0. */
export function numberField(value: unknown, field: string): number {
  const number = isPlainObject(value) ? value[field] : undefined;
  return typeof number === 'number' ? number : 0;
}
