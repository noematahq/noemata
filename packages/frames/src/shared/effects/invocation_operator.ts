import { OPERATOR_EXPR_IDS } from '@noemata/frames-schema/blocks/nodes/expressions/expression_ids.ts';

/** Expressions that accept the input of a pipeline or scoped invocation. */
const operators = new Set<string>([
  ...OPERATOR_EXPR_IDS,
  '@expr/http',
  '@expr/assert',
  '@expr/log',
  '@expr/emit',
  '@expr/connect',
  '@expr/agent_session',
]);

export function isInvocationOperator(expression: object): boolean {
  return operators.has(Object.keys(expression)[0]);
}
