import { describe, expect, it } from 'vitest';
import type { InMemoryExpression, NumberTextStyle } from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { InMemoryIllegalDivisionError } from './in_memory_illegal_division_error.ts';
import { compileInMemoryScalar, formatNumber, oncePerCompilation } from './in_memory_expression.ts';

const FLOAT64: InMemoryValueType = { value: { float: { bits: 64 } }, nullable: false };
const INT16: InMemoryValueType = {
  value: { integer: { bits: 16, signed: true } },
  nullable: false,
};
const INT64: InMemoryValueType = {
  value: { integer: { bits: 64, signed: true } },
  nullable: false,
};
const literal = (value: number | bigint | null): InMemoryExpression<number> => ({
  literal: { value, id: null },
});
const evaluate = (expression: InMemoryExpression<number>) =>
  compileInMemoryScalar(
    expression,
    () => () => null,
    () => () => null,
    oncePerCompilation,
  )(0);

describe('abs', () => {
  const UINT32: InMemoryValueType = {
    value: { integer: { bits: 32, signed: false } },
    nullable: false,
  };
  it.each([
    [-5, 5],
    [5, 5],
    [-0, 0],
    [-1.5, 1.5],
    [-9223372036854775808n, 9223372036854775808n],
    [7n, 7n],
    [null, null],
  ])('abs(%s) is %s', (value, expected) => {
    expect(evaluate({ abs: { expression: literal(value), type: UINT32 } })).toBe(expected);
  });
});

describe('divide and modulo', () => {
  it('divides integers as doubles, with the IEEE results for a zero divisor', () => {
    expect(evaluate({ divide: { left: literal(7), right: literal(2), type: FLOAT64 } })).toBe(3.5);
    expect(evaluate({ divide: { left: literal(7n), right: literal(0), type: FLOAT64 } })).toBe(
      Infinity,
    );
    expect(evaluate({ divide: { left: literal(0), right: literal(0), type: FLOAT64 } })).toBeNaN();
    expect(
      evaluate({ divide: { left: literal(null), right: literal(2), type: FLOAT64 } }),
    ).toBeNull();
  });

  const modulo = (
    left: number | bigint | null,
    right: number | bigint | null,
    type: InMemoryValueType,
    dividend_min: number | bigint | null = null,
  ): InMemoryExpression<number> => ({
    modulo: { left: literal(left), right: literal(right), type, dividend_min },
  });

  it('takes the remainder with the dividend sign', () => {
    expect(evaluate(modulo(-7, 3, INT16))).toBe(-1);
    expect(evaluate(modulo(7n, -3n, INT64))).toBe(1n);
    expect(evaluate(modulo(7.5, 2, FLOAT64))).toBe(1.5);
    expect(evaluate(modulo(7.5, 0, FLOAT64))).toBeNaN();
  });

  it('computes a float remainder as ClickHouse does, not as fmod', () => {
    // `1e17 / 3` rounds, so ClickHouse's `a - trunc(a / b) * b` is 0 where
    // `fmod` is exact; the fraction case differs in the last bits.
    expect(evaluate(modulo(1e17, 3, FLOAT64))).toBe(0);
    expect(evaluate(modulo(123456789.987, 0.1, FLOAT64))).toBe(0.08699999749660492);
  });

  it('raises on an integer remainder by zero and on the minimal dividend over -1', () => {
    expect(() => evaluate(modulo(7, 0, INT16))).toThrow(InMemoryIllegalDivisionError);
    expect(() => evaluate(modulo(-128, -1, INT16, -128))).toThrow(
      'Division of minimal signed number by minus one',
    );
    // An unsigned divisor carries no minimum, and ClickHouse returns 0.
    expect(evaluate(modulo(-128, -1, INT16))).toBe(0);
  });
});

describe('formatNumber', () => {
  const clickhouse: NumberTextStyle = {
    exponent_plus: false,
    nan: 'nan',
    infinity: 'inf',
    negative_zero: '-0',
  };

  it.each([
    [1e21, '1e21'],
    [1e100, '1e100'],
    [1e-7, '1e-7'],
    [1e-300, '1e-300'],
    [0.000001, '0.000001'],
    [123456789012345680000, '123456789012345680000'],
    [0.1 + 0.2, '0.30000000000000004'],
    [100, '100'],
    [2.5, '2.5'],
    [-0, '-0'],
    [NaN, 'nan'],
    [Infinity, 'inf'],
    [-Infinity, '-inf'],
  ])('%p prints as %s in the ClickHouse style', (value, text) => {
    expect(formatNumber(value, clickhouse)).toBe(text);
  });

  it('keeps the exponent sign when the style asks for it', () => {
    expect(formatNumber(1e21, { ...clickhouse, exponent_plus: true })).toBe('1e+21');
  });
});
