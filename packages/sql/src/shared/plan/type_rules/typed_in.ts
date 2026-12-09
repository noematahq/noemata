import { scalarValueType } from '../in_memory_type.ts';
import type { InMemoryOperands } from '../in_memory_type_rules.ts';
import type { InMemoryExpression, InMemoryTypedExpression } from '../query_plan.ts';

/**
 * Tests membership of operand 0 in constant string or integer items, using
 * the dialect's NULL semantics. Each item must be a constant or value hole
 * with the operand's family or the NULL type. Typing reads no item values;
 * execution reads them, and an out-of-range integer matches no row.
 */
export function typedIn(
  operands: InMemoryOperands,
  nulls: 'unknown' | 'propagate' | 'equal',
  negated: boolean,
): InMemoryTypedExpression | undefined {
  if (operands.count < 2) {
    return undefined;
  }
  const operand = operands.at(0);
  if (operand === undefined) {
    return undefined;
  }
  const type = operand.type.value;
  if (!('integer' in type || 'string' in type)) {
    return undefined;
  }
  const items: InMemoryExpression[] = [];
  let nullableItem = false;
  for (let index = 1; index < operands.count; index++) {
    const item = operands.at(index);
    if (item === undefined || !operands.isConstant(item)) {
      return undefined;
    }
    const itemType = item.type.value;
    if (!(
      'null' in itemType ||
      ('string' in type && 'string' in itemType) ||
      ('integer' in type && 'integer' in itemType)
    )) {
      return undefined;
    }
    nullableItem ||= item.type.nullable;
    items.push(item.expression);
  }
  return {
    expression: { in: { expression: operand.expression, items, nulls, negated } },
    type: scalarValueType(
      'boolean',
      (nulls !== 'equal' && operand.type.nullable) || (nulls === 'unknown' && nullableItem),
    ),
  };
}
