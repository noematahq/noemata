import lodashIsPlainObject from 'lodash-es/isPlainObject.js';

/** Narrowing wrapper — lodash's guard returns a bare `boolean`. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return lodashIsPlainObject(value);
}
