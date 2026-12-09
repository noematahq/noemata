import { describe, expect, it } from 'vitest';
import type { InMemoryExpression } from '@noemata/sql/plan/query_plan.ts';
import { literalValueType, type InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { InMemoryConversionError } from './in_memory_conversion_error.ts';
import { compileInMemoryScalar, oncePerCompilation } from './in_memory_expression.ts';

const INT64: InMemoryValueType = {
  value: { integer: { bits: 64, signed: true } },
  nullable: false,
};
const literal = (value: number | bigint | boolean | null): InMemoryExpression<number> => ({
  literal: { value, id: null },
});
const evaluate = (expression: InMemoryExpression<number>) =>
  compileInMemoryScalar(
    expression,
    () => () => null,
    () => () => null,
    oncePerCompilation,
  )(0);
const cast = (value: number | bigint | boolean | null) =>
  evaluate({
    cast: {
      nulls: 'propagate',
      expression: literal(value),
      source_type: literalValueType(value),
      type: INT64,
    },
  });

describe('cast to Int64', () => {
  it('truncates a float toward zero', () => {
    expect(cast(1.9)).toBe(1n);
    expect(cast(-1.9)).toBe(-1n);
    expect(cast(0.5)).toBe(0n);
    expect(cast(-0.5)).toBe(0n);
    expect(cast(1_500_000_000_000_000_000)).toBe(1_500_000_000_000_000_000n);
  });

  it('converts a float below the Int64 range to INT64_MIN', () => {
    expect(cast(-1e19)).toBe(-9223372036854775808n);
  });

  it('raises for a float at or above 2^63, which ClickHouse converts by CPU', () => {
    expect(() => cast(2 ** 63)).toThrow(InMemoryConversionError);
    expect(() => cast(1e19)).toThrow(InMemoryConversionError);
    expect(cast(2 ** 62)).toBe(4611686018427387904n);
  });

  it('raises for NaN and the infinities, as ClickHouse does', () => {
    expect(() => cast(Number.NaN)).toThrow(InMemoryConversionError);
    expect(() => cast(Number.POSITIVE_INFINITY)).toThrow(InMemoryConversionError);
  });

  it('reinterprets a 64-bit integer, wrapping a UInt64 past 2^63', () => {
    expect(cast(18446744073709551615n)).toBe(-1n);
    expect(cast(7n)).toBe(7n);
    expect(cast(true)).toBe(1n);
    expect(cast(null)).toBeNull();
  });
});

describe('from_epoch_millis', () => {
  it('reads an integer as a temporal cell of that many milliseconds', () => {
    expect(evaluate({ from_epoch_millis: { expression: literal(1_700_000_000_123n) } })).toBe(
      1_700_000_000_123,
    );
    expect(evaluate({ from_epoch_millis: { expression: literal(5) } })).toBe(5);
    expect(evaluate({ from_epoch_millis: { expression: literal(null) } })).toBeNull();
  });
});
