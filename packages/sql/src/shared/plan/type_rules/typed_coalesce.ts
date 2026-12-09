import type { InMemoryOperands, InMemoryTypeRules } from '../in_memory_type_rules.ts';
import type { InMemoryTypedExpression } from '../query_plan.ts';
import { commonValueType } from './common_value_type.ts';

/**
 * `COALESCE` over every operand, each in its branch representation, with
 * first-non-NULL evaluation and a common result type. With
 * `truncateNonNullable`, the operands after the first non-nullable one are
 * typed but left out of the instruction.
 */
export function typedCoalesce(
  rules: InMemoryTypeRules,
  operands: InMemoryOperands,
  truncateNonNullable: boolean,
): InMemoryTypedExpression | undefined {
  if (operands.count === 0) {
    return undefined;
  }
  const values: InMemoryTypedExpression[] = [];
  for (let index = 0; index < operands.count; index++) {
    const value = operands.at(index);
    const lowered = value === undefined ? undefined : rules.result(value, 'branch');
    if (lowered === undefined) {
      return undefined;
    }
    values.push(lowered);
  }
  const firstPresent = values.findIndex(({ type }) => !type.nullable);
  const reachable =
    truncateNonNullable && firstPresent >= 0 ? values.slice(0, firstPresent + 1) : values;
  const common = commonValueType(reachable.map(({ type }) => type));
  if (common === undefined) {
    return undefined;
  }
  const type = { ...common, nullable: values.every(({ type }) => type.nullable) };
  return {
    type,
    expression: {
      coalesce: {
        expressions: reachable.map(({ expression, type: source_type }) => ({
          cast: { nulls: 'propagate', expression, source_type, type },
        })),
      },
    },
  };
}
