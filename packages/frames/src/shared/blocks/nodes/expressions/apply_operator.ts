import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

const QUERY_TYPES = new Set([
  '@expr/query',
  '@expr/range_query',
  '@expr/timeseries_query',
  '@expr/unbound_query',
]);

/**
 * Apply an operator to the incoming value unless it selects an explicit
 * source: a `from`, the arms of a `union_all`, or SQL text.
 */
export function applyOperator(operator: AbstractExpression, from: Expression): Expression {
  const { type, input } = parseExpression(operator);
  if (
    Array.isArray(input) ||
    (input !== null && typeof input === 'object' && ('from' in input || 'union_all' in input)) ||
    (QUERY_TYPES.has(type) &&
      (typeof input === 'string' ||
        (input !== null && typeof input === 'object' && 'sql' in input)))
  ) {
    return operator as Expression;
  }
  return { [type]: [from, input] } as Expression;
}
