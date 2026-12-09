import { describe, expect, it } from 'vitest';
import type { InMemoryExpression } from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { compileInMemoryScalar, oncePerCompilation } from './in_memory_expression.ts';

const LIST: InMemoryValueType = {
  value: { list: { element: { value: { float: { bits: 64 } }, nullable: true } } },
  nullable: false,
};
const literal = (value: number | bigint | string | null): InMemoryExpression<number> => ({
  literal: { value, id: null },
});
const column = (ref: number): InMemoryExpression<number> => ({ column: { ref } });
const cells: unknown[] = [
  [1, null, 3],
  new Float64Array([4, 5]),
  null,
  [Number.NaN, -0],
  new BigInt64Array([9007199254740993n]),
];
const evaluate = (expression: InMemoryExpression<number>) =>
  compileInMemoryScalar(
    expression,
    (ref) => () => cells[ref] as never,
    () => () => null,
    oncePerCompilation,
  )(0);

describe('list instructions', () => {
  it('builds an array of the element values', () => {
    expect(
      evaluate({ list: { elements: [literal(1), literal(null), literal(2.5)], type: LIST } }),
    ).toEqual([1, null, 2.5]);
    expect(evaluate({ list: { elements: [], type: LIST } })).toEqual([]);
  });

  it('coerces the elements to the declared element type', () => {
    expect(evaluate({ list: { elements: [literal(7n), literal(2)], type: LIST } })).toEqual([7, 2]);
    expect(
      evaluate({
        list: {
          elements: [literal(7), literal(null)],
          type: {
            value: {
              list: { element: { value: { integer: { bits: 64, signed: true } }, nullable: true } },
            },
            nullable: false,
          },
        },
      }),
    ).toEqual([7n, null]);
  });

  it('concatenates arrays and typed arrays, NULL when an operand is', () => {
    expect(
      evaluate({
        list_concat: {
          arrays: [column(0), column(1), { list: { elements: [literal(6)], type: LIST } }],
          type: LIST,
        },
      }),
    ).toEqual([1, null, 3, 4, 5, 6]);
    expect(evaluate({ list_concat: { arrays: [column(0), column(2)], type: LIST } })).toBeNull();
  });

  it.each([
    [1, [1, null, 3]],
    [2, [null, 3]],
    [4, []],
    [-1, [3]],
    [-2, [null, 3]],
    [-10, [1, null, 3]],
    [0, []],
  ])('slices from offset %s as arraySlice does', (offset, expected) => {
    expect(
      evaluate({
        list_slice: { source: column(0), offset: { literal: { value: offset, id: null } } },
      }),
    ).toEqual(expected);
  });

  it.each([
    [2, [null, 3]],
    [2n, [null, 3]],
    [-1, [3]],
    [-10, [1, null, 3]],
    [0, []],
  ])('slices from the execution parameter offset %s', (offset, expected) => {
    const parameters = [offset];
    const slice = compileInMemoryScalar(
      { list_slice: { source: column(0), offset: { parameter: { index: 0 } } } },
      (ref) => () => cells[ref] as never,
      (index) => () => parameters[index]!,
      oncePerCompilation,
    );
    expect(slice(0)).toEqual(expected);
  });

  it('slices a typed array to a plain array and NULL to NULL', () => {
    expect(
      evaluate({ list_slice: { source: column(1), offset: { literal: { value: -1, id: null } } } }),
    ).toEqual([5]);
    expect(
      evaluate({ list_slice: { source: column(2), offset: { literal: { value: 1, id: null } } } }),
    ).toBeNull();
  });

  it.each([
    [column(0), literal(3), true],
    [column(0), literal(3n), true],
    [column(0), literal(null), true],
    [column(1), literal(5n), true],
    [column(1), literal(null), false],
    [column(1), literal(6), false],
    [column(2), literal(null), false],
    [column(3), literal(Number.NaN), false],
    [column(3), literal(0), true],
    [column(4), literal(9007199254740993n), true],
    [column(4), literal(9007199254740992), false],
  ])('tests list membership by value %#', (source, needle, expected) => {
    expect(evaluate({ list_has: { source, needle } })).toBe(expected);
  });
});
