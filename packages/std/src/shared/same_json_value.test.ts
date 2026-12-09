import { expect, test } from 'vitest';
import { sameJsonValue } from './same_json_value.ts';

const date = new Date(0);

test('compares JSON data structurally and other objects by identity', () => {
  const cases: Array<[string, unknown, unknown]> = [
    ['equal primitives', 'a', 'a'],
    ['different primitives', 1, '1'],
    ['null and an object', null, {}],
    ['nested equal data', { a: [1, { b: null }], c: 'x' }, { a: [1, { b: null }], c: 'x' }],
    ['different nested value', { a: [1, { b: null }] }, { a: [1, { b: 0 }] }],
    ['the same keys in another order', { a: 1, b: 2 }, { b: 2, a: 1 }],
    ['an extra key', { a: 1 }, { a: 1, b: 2 }],
    ['arrays of different lengths', [1, 2], [1, 2, 3]],
    ['an array and an object', [], {}],
    ['one date', date, date],
    ['two equal dates', new Date(0), new Date(0)],
  ];
  expect(Object.fromEntries(cases.map(([name, a, b]) => [name, sameJsonValue(a, b)]))).toEqual({
    'equal primitives': true,
    'different primitives': false,
    'null and an object': false,
    'nested equal data': true,
    'different nested value': false,
    'the same keys in another order': false,
    'an extra key': false,
    'arrays of different lengths': false,
    'an array and an object': false,
    'one date': true,
    'two equal dates': false,
  });
});

test('reports values as the same only when their JSON text is the same', () => {
  const values: unknown[] = [
    null,
    0,
    'a',
    true,
    [],
    [null],
    {},
    { a: 1, b: [2] },
    { b: [2], a: 1 },
    { a: 1, b: [2, 3] },
    [{ a: 1 }, 'a'],
  ];
  const mismatches = values.flatMap((a) =>
    values
      .filter((b) => sameJsonValue(a, b) && JSON.stringify(a) !== JSON.stringify(b))
      .map((b) => [a, b]),
  );
  expect(mismatches).toEqual([]);
});
