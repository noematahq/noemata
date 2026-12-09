import type { InMemoryValueType } from '../in_memory_type.ts';
import type { InMemoryWindowOp } from '../in_memory_type_rules.ts';
import type { InMemoryTypedExpression, InMemoryWindowValue } from '../query_plan.ts';
import { sumValueType } from './typed_aggregates.ts';

/**
 * The window value of `op` and its result type. `row_number` and `count`
 * are `UInt64`. `sum` widens the operand's numeric family to its 64-bit
 * sibling: `sum(Int*)` returns `Int64`, `sum(UInt*)` `UInt64`, `sum(Float*)`
 * `Float64`, and `sum(Bool)` a `UInt64` truthy count. The sum is nullable
 * when the operand is: an all-null partition then returns NULL. A window
 * partition is never empty.
 */
export function typedWindow(
  op: InMemoryWindowOp,
  argument: InMemoryTypedExpression | null,
): { value: InMemoryWindowValue; type: InMemoryValueType } | undefined {
  if ('row_number' in op) {
    // The executor emits `bigint` values to keep the 64-bit width.
    return {
      value: { row_number: {} },
      type: { value: { integer: { bits: 64, signed: false } }, nullable: false },
    };
  }
  if ('count' in op) {
    return {
      value: { count: { expression: argument === null ? null : argument.expression } },
      type: { value: { integer: { bits: 64, signed: false } }, nullable: false },
    };
  }
  if (argument === null) {
    return undefined;
  }
  const type = sumValueType(argument.type.value, argument.type.nullable);
  return type === undefined
    ? undefined
    : { value: { sum: { expression: argument.expression } }, type };
}
