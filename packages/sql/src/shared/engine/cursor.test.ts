import { describe, expect, it } from 'vitest';
import {
  cursorEnvironment,
  cursorOf,
  cursorPosition,
  cursorRegion,
  MAX_CURSOR_ENVIRONMENT,
  MAX_CURSOR_POSITION,
  MAX_CURSOR_REGION,
  NO_CURSOR,
  NULL_OPERAND,
} from './cursor.ts';
import { CursorRangeError } from './cursor_errors.ts';

/** The parts of the cursor of `environment`, `region` and `position`, in that order. */
function roundTrip(environment: number, region: number, position: number): number[] {
  const cursor = cursorOf(environment, region, position);
  return [cursorEnvironment(cursor), cursorRegion(cursor), cursorPosition(cursor)];
}

/** The message of the error that `packing` throws, when it is a {@link CursorRangeError}. */
function rangeError(packing: () => number): string | undefined {
  try {
    packing();
  } catch (error) {
    return CursorRangeError.is(error) ? error.message : undefined;
  }
  return undefined;
}

describe('cursorOf', () => {
  it('packs every part at its limits and unpacks the same parts', () => {
    const parts = [
      [0, 0, 0],
      [0, 0, MAX_CURSOR_POSITION],
      [0, MAX_CURSOR_REGION, 0],
      [MAX_CURSOR_ENVIRONMENT, 0, 0],
      [MAX_CURSOR_ENVIRONMENT, MAX_CURSOR_REGION, MAX_CURSOR_POSITION],
      [1, 2, 0x8000_0000],
      [513, 767, 0x7fff_ffff],
    ] as const;
    expect(
      parts.map(([environment, region, position]) => roundTrip(environment, region, position)),
    ).toEqual(parts);
  });

  it('gives a safe integer that differs from every other cursor and from the reserved cursors', () => {
    const greatest = cursorOf(MAX_CURSOR_ENVIRONMENT, MAX_CURSOR_REGION, MAX_CURSOR_POSITION);
    const cursors = [
      cursorOf(0, 0, 0),
      cursorOf(0, 0, 1),
      cursorOf(0, 1, 0),
      cursorOf(1, 0, 0),
      cursorOf(1, 1, 1),
      greatest,
    ];
    expect({
      safe: Number.isSafeInteger(greatest),
      distinct: new Set([...cursors, NO_CURSOR, NULL_OPERAND]).size,
    }).toEqual({ safe: true, distinct: cursors.length + 2 });
  });

  it('throws a CursorRangeError for a part above its limit and does not truncate it', () => {
    expect({
      environment: rangeError(() => cursorOf(MAX_CURSOR_ENVIRONMENT + 1, 0, 0)),
      region: rangeError(() => cursorOf(0, MAX_CURSOR_REGION + 1, 0)),
      position: rangeError(() => cursorOf(0, 0, MAX_CURSOR_POSITION + 1)),
      negative: rangeError(() => cursorOf(0, 0, -1)),
    }).toEqual({
      environment:
        'The environment index 1024 of a statement cursor is outside the range 0 to 1023.',
      region: 'The region index 1024 of a statement cursor is outside the range 0 to 1023.',
      position:
        'The record position 4294967296 of a statement cursor is outside the range 0 to 4294967295.',
      negative:
        'The record position -1 of a statement cursor is outside the range 0 to 4294967295.',
    });
    expect(CursorRangeError.is(new Error('other'))).toBe(false);
  });
});
