import { describe, expect, it } from 'vitest';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { InMemoryTypedExpression } from '@noemata/sql/plan/query_plan.ts';
import { planClickHouseArith } from './in_memory_arith.ts';

const integer = (bits: 8 | 16 | 32 | 64, signed: boolean, nullable = false): InMemoryValueType => ({
  value: { integer: { bits, signed } },
  nullable,
});
const float = (bits: 32 | 64, nullable = false): InMemoryValueType => ({
  value: { float: { bits } },
  nullable,
});
const operand = (type: InMemoryValueType, ref = 'x'): InMemoryTypedExpression => ({
  type,
  expression: { column: { ref } },
});
const typeName = (type: InMemoryValueType | undefined): string | undefined =>
  type === undefined
    ? undefined
    : 'integer' in type.value
      ? `${type.value.integer.signed ? 'Int' : 'UInt'}${type.value.integer.bits}`
      : 'float' in type.value
        ? `Float${type.value.float.bits}`
        : 'other';

describe('planClickHouseArith', () => {
  it.each([
    // The values ClickHouse reports from `toTypeName(a <op> b)`: a sum or
    // product is signed when an operand is; a difference always is.
    ['UInt8 + UInt8', 'add', integer(8, false), integer(8, false), 'UInt16'],
    ['UInt8 * UInt8', 'multiply', integer(8, false), integer(8, false), 'UInt16'],
    ['UInt8 - UInt8', 'subtract', integer(8, false), integer(8, false), 'Int16'],
    ['UInt32 - UInt8', 'subtract', integer(32, false), integer(8, false), 'Int64'],
    ['UInt64 - UInt64', 'subtract', integer(64, false), integer(64, false), 'Int64'],
    ['Int32 - UInt8', 'subtract', integer(32, true), integer(8, false), 'Int64'],
    ['UInt16 + Int8', 'add', integer(16, false), integer(8, true), 'Int32'],
  ] as const)('%s', (_name, operation, left, right, expected) => {
    expect(typeName(planClickHouseArith(operation, operand(left), operand(right))?.type)).toBe(
      expected,
    );
  });

  it('divides to Float64 whatever the operands, propagating nullability', () => {
    const planned = planClickHouseArith(
      'divide',
      operand(integer(64, false)),
      operand(integer(8, true, true)),
    );
    expect(typeName(planned?.type)).toBe('Float64');
    expect(planned?.type.nullable).toBe(true);
    expect(planned?.expression).toEqual({
      divide: {
        left: { column: { ref: 'x' } },
        right: { column: { ref: 'x' } },
        type: planned?.type,
      },
    });
  });

  it.each([
    // The remainder's sign is the dividend's, its width the divisor's, one
    // step wider for a signed dividend: the values ClickHouse reports from
    // `toTypeName(a % b)`.
    ['UInt8 % UInt8', integer(8, false), integer(8, false), 'UInt8'],
    ['UInt8 % Int32', integer(8, false), integer(32, true), 'UInt32'],
    ['Int64 % UInt8', integer(64, true), integer(8, false), 'Int16'],
    ['UInt16 % UInt8', integer(16, false), integer(8, false), 'UInt8'],
    ['Int32 % Int32', integer(32, true), integer(32, true), 'Int64'],
    ['Int8 % UInt8', integer(8, true), integer(8, false), 'Int16'],
    ['Int64 % Int64', integer(64, true), integer(64, true), 'Int64'],
    ['Float64 % Int32', float(64), integer(32, true), 'Float64'],
    ['Int32 % Float32', integer(32, true), float(32), 'Float64'],
  ])('%s', (_name, left, right, expected) => {
    expect(typeName(planClickHouseArith('modulo', operand(left), operand(right))?.type)).toBe(
      expected,
    );
  });

  it.each([
    // ClickHouse returns 0 for `toInt64(-7) % toUInt64(3)`. The planner leaves
    // wide mixed-signedness operands for ClickHouse.
    ['Int64 % UInt64', integer(64, true), integer(64, false)],
    ['UInt64 % Int8', integer(64, false), integer(8, true)],
    ['UInt32 % Int8', integer(32, false), integer(8, true)],
  ])('refuses %s', (_name, left, right) => {
    expect(planClickHouseArith('modulo', operand(left), operand(right))).toBeUndefined();
  });

  it.each([
    ['Int8 % Int8', integer(8, true), integer(8, true), -128],
    ['Int64 % Int64', integer(64, true), integer(64, true), -(1n << 63n)],
    ['Int32 % Int8', integer(32, true), integer(8, true), -2147483648],
    ['Int8 % UInt8', integer(8, true), integer(8, false), null],
    ['UInt8 % Int8', integer(8, false), integer(8, true), null],
    ['Float64 % Int8', float(64), integer(8, true), null],
  ])('%s carries the dividend minimum ClickHouse refuses over -1', (_name, left, right, min) => {
    const planned = planClickHouseArith('modulo', operand(left), operand(right));
    expect(planned?.expression).toMatchObject({ modulo: { dividend_min: min } });
  });

  it('refuses a non-numeric operand', () => {
    const text: InMemoryValueType = { value: { string: {} }, nullable: false };
    expect(
      planClickHouseArith('divide', operand(text), operand(integer(8, false))),
    ).toBeUndefined();
    expect(
      planClickHouseArith('modulo', operand(integer(8, false)), operand(text)),
    ).toBeUndefined();
  });
});
