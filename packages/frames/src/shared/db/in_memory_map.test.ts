import { describe, expect, it } from 'vitest';
import type { InMemoryExpression } from '@noemata/sql/plan/query_plan.ts';
import { compileInMemoryScalar, oncePerCompilation } from './in_memory_expression.ts';
import { InMemoryMapSizeError } from './in_memory_map_size_error.ts';

const literal = (value: string | null): InMemoryExpression<number> => ({
  literal: { value, id: null },
});
const column = (ref: number): InMemoryExpression<number> => ({ column: { ref } });
const cells: unknown[] = [
  [
    ['service.name', 'cart'],
    ['k', 'first'],
    ['k', 'second'],
  ],
  ['a', 'b'],
  ['x', null],
  ['x'],
  [],
];
const evaluate = (expression: InMemoryExpression<number>) =>
  compileInMemoryScalar(
    expression,
    (ref) => () => cells[ref] as never,
    () => () => null,
    oncePerCompilation,
  )(0);

describe('map instructions', () => {
  it('builds the entries in argument order and keeps a repeated key', () => {
    expect(
      evaluate({
        map: { arguments: [literal('a'), literal('1'), literal('a'), literal(null)] },
      }),
    ).toEqual([
      ['a', '1'],
      ['a', null],
    ]);
  });

  it('pairs a key array with a value array', () => {
    expect(evaluate({ map_from_arrays: { keys: column(1), items: column(2) } })).toEqual([
      ['a', 'x'],
      ['b', null],
    ]);
    expect(evaluate({ map_from_arrays: { keys: column(4), items: column(4) } })).toEqual([]);
  });

  it('raises for arrays of different lengths, as ClickHouse does', () => {
    expect(() => evaluate({ map_from_arrays: { keys: column(1), items: column(3) } })).toThrow(
      InMemoryMapSizeError,
    );
  });

  it.each([
    ['service.name', '', 'cart'],
    ['k', '', 'first'],
    ['absent', '', ''],
    ['absent', null, null],
  ])('reads key %s with missing value %s as %s', (key, missing, expected) => {
    expect(evaluate({ map_element: { source: column(0), lookup: literal(key), missing } })).toBe(
      expected,
    );
  });

  it('reads the missing value from an empty map', () => {
    expect(
      evaluate({ map_element: { source: column(4), lookup: literal('k'), missing: '' } }),
    ).toBe('');
  });
});
