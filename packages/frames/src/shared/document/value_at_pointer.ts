import { unescapePointerSegment } from '@noemata/cwd/json';

/** The value at JSON pointer `pointer` in `value`, or `undefined` when none exists. */
export function valueAtPointer(value: unknown, pointer: string): unknown {
  let current = value;
  for (const segment of pointer.split('/').slice(1)) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[unescapePointerSegment(segment)];
  }
  return current;
}
