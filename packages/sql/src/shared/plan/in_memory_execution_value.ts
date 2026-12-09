import type { InMemoryExecutionValue, InMemoryTypedExpression } from './query_plan.ts';

/**
 * `operand` as an instruction holds it for the executor to read at
 * execution, or `undefined` when the operand is neither a constant of the
 * statement nor an execution parameter. The constant is held without the id
 * of its node, so instructions that hold equal constants at two positions of
 * a statement are equal.
 */
export function inMemoryExecutionValue(
  operand: InMemoryTypedExpression | undefined,
): InMemoryExecutionValue | undefined {
  if (operand === undefined || !('literal' in operand.expression)) {
    return undefined;
  }
  const { literal } = operand.expression;
  return literal.id === null ? { literal } : { literal: { ...literal, id: null } };
}
