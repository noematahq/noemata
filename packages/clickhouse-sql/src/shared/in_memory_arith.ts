import type { InMemoryExpression, InMemoryTypedExpression } from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';

export type ArithOperation = 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo';

type IntegerType = { bits: 8 | 16 | 32 | 64; signed: boolean };

const FLOAT64: InMemoryValueType['value'] = { float: { bits: 64 } };

/** The next wider integer width, capped at 64 bits. */
function nextSize(bits: IntegerType['bits']): IntegerType['bits'] {
  return bits === 8 ? 16 : bits === 16 ? 32 : 64;
}

/** Plans supported integer and float arithmetic with ClickHouse result types. */
export function planClickHouseArith(
  operation: ArithOperation,
  left: InMemoryTypedExpression,
  right: InMemoryTypedExpression,
): InMemoryTypedExpression | undefined {
  const a = left.type.value;
  const b = right.type.value;
  if ((!('integer' in a) && !('float' in a)) || (!('integer' in b) && !('float' in b))) {
    return undefined;
  }
  const value = resultType(operation, a, b);
  if (value === undefined) {
    return undefined;
  }
  const type: InMemoryValueType = { value, nullable: left.type.nullable || right.type.nullable };
  const payload = { left: left.expression, right: right.expression, type };
  const expression: InMemoryExpression =
    operation === 'add'
      ? { add: payload }
      : operation === 'subtract'
        ? { subtract: payload }
        : operation === 'multiply'
          ? { multiply: payload }
          : operation === 'divide'
            ? { divide: payload }
            : { modulo: { ...payload, dividend_min: signedDividendMin(a, b) } };
  return { type, expression };
}

/** Returns the minimum value for a signed integer dividend, when applicable. */
function signedDividendMin(
  a: InMemoryValueType['value'],
  b: InMemoryValueType['value'],
): number | bigint | null {
  if (!('integer' in a) || !('integer' in b) || !a.integer.signed || !b.integer.signed) {
    return null;
  }
  const min = -(1n << BigInt(a.integer.bits - 1));
  return a.integer.bits === 64 ? min : Number(min);
}

function resultType(
  operation: ArithOperation,
  a: InMemoryValueType['value'],
  b: InMemoryValueType['value'],
): InMemoryValueType['value'] | undefined {
  if (operation === 'divide' || !('integer' in a) || !('integer' in b)) {
    return FLOAT64;
  }
  if (operation === 'modulo') {
    if (a.integer.signed !== b.integer.signed) {
      const unsigned = a.integer.signed ? b.integer : a.integer;
      if (unsigned.bits >= 32) {
        return undefined;
      }
    }
    return {
      integer: {
        bits: a.integer.signed ? nextSize(b.integer.bits) : b.integer.bits,
        signed: a.integer.signed,
      },
    };
  }
  return {
    integer: {
      bits:
        a.integer.bits === 64 || b.integer.bits === 64
          ? 64
          : a.integer.bits === 32 || b.integer.bits === 32
            ? 64
            : a.integer.bits === 16 || b.integer.bits === 16
              ? 32
              : 16,
      signed: operation === 'subtract' || a.integer.signed || b.integer.signed,
    },
  };
}
