import type { InMemoryValueType } from '../in_memory_type.ts';
import type { InMemoryOperands } from '../in_memory_type_rules.ts';
import type {
  InMemoryAggregateValue,
  InMemoryScalar,
  InMemoryTypedExpression,
} from '../query_plan.ts';

/** The value and nullability an aggregate returns over no rows, or `undefined` to refuse. */
export type EmptyAggregate = (
  value: InMemoryTypedExpression,
) => { value: InMemoryScalar; nullable: boolean } | undefined;

/** ANY skips NULL arguments and retains the first value; `empty` supplies empty-input semantics. */
export function typedAny(
  argument: InMemoryTypedExpression | undefined,
  empty: EmptyAggregate,
): InMemoryAggregateValue | undefined {
  if (argument === undefined || 'null' in argument.type.value) {
    return undefined;
  }
  const result = empty(argument);
  return result === undefined
    ? undefined
    : {
        type: { ...argument.type, nullable: result.nullable },
        first: { expression: argument.expression, empty: result.value },
      };
}

/**
 * COUNT ignores NULL values and returns a non-null 64-bit integer with the
 * dialect's signedness. `count(*)` has no operand; `count(DISTINCT x)` counts
 * the distinct values of one scalar operand.
 */
export function typedCount(
  operands: InMemoryOperands,
  distinct: boolean,
  signed: boolean,
): InMemoryAggregateValue | undefined {
  const type = { value: { integer: { bits: 64 as const, signed } }, nullable: false };
  if (operands.count === 0) {
    return { count: { expression: null }, type };
  }
  const argument = operands.at(0);
  if (argument === undefined) {
    return undefined;
  }
  if (!distinct) {
    return { count: { expression: argument.expression }, type };
  }
  // A list or map cell has no value identity, and a NULL-only argument has no
  // values to count. Float32 values computed in memory are not rounded to 32 bits.
  const value = argument.type.value;
  return 'list' in value ||
    'map' in value ||
    'null' in value ||
    ('float' in value && value.float.bits !== 64)
    ? undefined
    : { count_distinct: { expression: argument.expression }, type };
}

/** MAX ignores NULL arguments; the dialect supplies empty-input, ordering and NaN semantics. */
export function typedMax(
  argument: InMemoryTypedExpression | undefined,
  options: { strings: 'utf8' | 'utf16'; nan: 'ignore' | 'greatest'; empty: EmptyAggregate },
): InMemoryAggregateValue | undefined {
  if (argument === undefined || 'null' in argument.type.value) {
    return undefined;
  }
  const empty = options.empty(argument);
  if (empty === undefined) {
    return undefined;
  }
  return {
    type: { ...argument.type, nullable: empty.nullable },
    max: {
      expression: argument.expression,
      empty: empty.value,
      strings: options.strings,
      nan: options.nan,
    },
  };
}

/**
 * The 64-bit sibling of a summed operand's numeric family: `Int64` for a
 * signed integer, `UInt64` for an unsigned integer or a boolean (a truthy
 * count), `Float64` for a float, and `undefined` for any other operand.
 */
export function sumValueType(
  operand: InMemoryValueType['value'],
  nullable: boolean,
): InMemoryValueType | undefined {
  if ('integer' in operand) {
    return { value: { integer: { bits: 64, signed: operand.integer.signed } }, nullable };
  }
  if ('float' in operand) {
    return { value: { float: { bits: 64 } }, nullable };
  }
  return 'boolean' in operand
    ? { value: { integer: { bits: 64, signed: false } }, nullable }
    : undefined;
}

/** SUM ignores NULL arguments; the dialect supplies result widening and empty-input semantics. */
export function typedSum(
  argument: InMemoryTypedExpression | undefined,
  options: {
    result: (value: InMemoryTypedExpression) => InMemoryValueType | undefined;
    empty: (value: InMemoryTypedExpression) => InMemoryScalar;
  },
): InMemoryAggregateValue | undefined {
  if (argument === undefined) {
    return undefined;
  }
  const type = options.result(argument);
  return type === undefined
    ? undefined
    : { sum: { expression: argument.expression, empty: options.empty(argument) }, type };
}
