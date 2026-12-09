import { expect, it } from 'vitest';
import { createInMemoryExpressionAnalyzer } from './analyze_in_memory_expression.ts';
import type { InMemoryExpression } from './query_plan.ts';
import { scalarValueType, type InMemoryValueType } from './in_memory_type.ts';

it('propagates row dependence and observable errors through shared instructions', () => {
  const analyze = createInMemoryExpressionAnalyzer<number>();
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const converted: InMemoryExpression<number> = {
    cast: {
      nulls: 'propagate',
      expression: column,
      source_type: scalarValueType('number', false),
      type: scalarValueType('bigint', false),
    },
  };
  const expressions: Record<string, InMemoryExpression<number>> = {
    literal: { literal: { value: true, id: null } },
    column,
    converted,
    nested: { coalesce: { expressions: [converted, { literal: { value: 0n, id: null } }] } },
    hash: { sha256_hex: { expression: { literal: { value: 'constant', id: null } } } },
    modulo: {
      modulo: {
        left: column,
        right: { literal: { value: 0, id: null } },
        type: scalarValueType('bigint', false),
        dividend_min: null,
      },
    },
  };
  expect(
    Object.fromEntries(
      Object.entries(expressions).map(([name, expression]) => [name, analyze(expression)]),
    ),
  ).toEqual({
    literal: { rowDependent: false, mayThrow: false, volatile: false },
    column: { rowDependent: true, mayThrow: false, volatile: false },
    converted: { rowDependent: true, mayThrow: true, volatile: false },
    nested: { rowDependent: true, mayThrow: true, volatile: false },
    hash: { rowDependent: false, mayThrow: false, volatile: false },
    modulo: { rowDependent: true, mayThrow: true, volatile: false },
  });
  expect(analyze(converted)).toBe(analyze(converted));
});

it('classifies cast failures from both source and target representations', () => {
  const analyze = createInMemoryExpressionAnalyzer<number>();
  const integer = { value: { integer: { bits: 32 as const, signed: true } }, nullable: true };
  const byte = { value: { integer: { bits: 8 as const, signed: false } }, nullable: false };
  const float = scalarValueType('number');
  const wide = scalarValueType('bigint');
  const boolean = scalarValueType('boolean');
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const cast = (
    source_type: InMemoryValueType,
    type: InMemoryValueType,
  ): InMemoryExpression<number> => ({
    cast: { nulls: 'propagate', expression: column, source_type, type },
  });
  const expressions = {
    widen: cast(integer, wide),
    signedness: cast({ value: { integer: { bits: 64, signed: true } }, nullable: false }, wide),
    bool_byte: cast(boolean, byte),
    float_widen: cast(integer, float),
    float_integer: cast(float, wide),
    null_rejected: {
      cast: { expression: column, source_type: integer, type: float, nulls: 'reject' },
    },
    null_integer: cast(scalarValueType('null'), wide),
    nested: {
      cast: { nulls: 'propagate', expression: cast(float, wide), source_type: wide, type: float },
    },
  } satisfies Record<string, InMemoryExpression<number>>;
  expect(
    Object.fromEntries(
      Object.entries(expressions).map(([name, expression]) => [name, analyze(expression).mayThrow]),
    ),
  ).toEqual({
    widen: false,
    signedness: false,
    bool_byte: false,
    float_widen: false,
    float_integer: true,
    null_rejected: true,
    null_integer: false,
    nested: true,
  });
});
