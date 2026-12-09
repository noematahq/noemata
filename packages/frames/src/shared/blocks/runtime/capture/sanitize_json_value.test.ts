import { describe, expect, test } from 'vitest';
import { sanitizeJSONValue } from './sanitize_json_value.ts';

describe('sanitizeJSONValue', () => {
  test('passes JSON values through untouched', () => {
    const value = { a: 1, b: 'x', c: [true, null], d: { e: 2.5 } };
    expect(sanitizeJSONValue(value)).toEqual({ value, converted: [], dropped: [] });
  });

  test('converts dates and bigints leaf by leaf', () => {
    expect(
      sanitizeJSONValue({
        seen: new Date('2026-01-01T00:00:00.000Z'),
        count: 42n,
        id: 2n ** 63n,
      }),
    ).toEqual({
      value: { seen: '2026-01-01T00:00:00.000Z', count: 42, id: (2n ** 63n).toString() },
      converted: ['$.seen', '$.count', '$.id'],
      dropped: [],
    });
  });

  test('drops unserializable leaves without discarding the container', () => {
    expect(
      sanitizeJSONValue({
        keep: 'x',
        fn: () => {},
        nan: Number.NaN,
        rows: [1, new Map(), 3],
      }),
    ).toEqual({
      // A dropped array element becomes null so sibling indices keep meaning.
      value: { keep: 'x', rows: [1, null, 3] },
      converted: [],
      dropped: ['$.fn', '$.nan', '$.rows[1]'],
    });
  });

  test('an unserializable root yields undefined', () => {
    expect(sanitizeJSONValue(new Map())).toEqual({
      value: undefined,
      converted: [],
      dropped: ['$'],
    });
  });

  test('a root date converts in place', () => {
    expect(sanitizeJSONValue(new Date('2026-01-01T00:00:00.000Z'))).toEqual({
      value: '2026-01-01T00:00:00.000Z',
      converted: ['$'],
      dropped: [],
    });
  });
});
