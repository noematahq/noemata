import type { Rule } from 'eslint';

type AssignmentNode = Extract<Rule.Node, { type: 'AssignmentExpression' }>;

/** Operators whose right-hand side V8 parses as the value assigned to the left-hand side. */
const OPERATORS = new Set(['=', '??=', '||=', '&&=']);

/** TypeScript wrappers that type stripping removes, leaving their operand as the assigned value. */
const TRANSPARENT = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
]);

/** An expression as the parser reports it, with the operand of a TypeScript wrapper. */
interface AssignedExpression {
  type: string;
  expression?: unknown;
}

function isExpression(value: unknown): value is AssignedExpression {
  return typeof value === 'object' && value !== null && 'type' in value;
}

/** The assigned expression without the TypeScript wrappers around it. */
function assignedValue(node: AssignmentNode): AssignedExpression {
  let value: AssignedExpression = node.right;
  while (TRANSPARENT.has(value.type) && isExpression(value.expression)) {
    value = value.expression;
  }
  return value;
}

/**
 * Rule: no-assigned-function-literal
 *
 * V8 allocates a function literal assigned directly to a property or element
 * in old space, such as `this.onSettle = () => {}`. The function and its
 * captured scope survive minor collections until a major collection. Class
 * fields, object literal members, and functions assigned through a `const`
 * are allocated in the young generation.
 */
export const noAssignedFunctionLiteralRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow assigning a function literal directly to a property or an element',
    },
    schema: [],
    messages: {
      assigned:
        'V8 allocates function literals assigned directly to properties or elements in old space. Declare the function as a class field or assign it to a `const` first.',
    },
  },
  create(context) {
    return {
      AssignmentExpression(node): void {
        if (!OPERATORS.has(node.operator) || node.left.type !== 'MemberExpression') {
          return;
        }
        const { type } = assignedValue(node);
        if (type === 'ArrowFunctionExpression' || type === 'FunctionExpression') {
          context.report({ node: node.right, messageId: 'assigned' });
        }
      },
    };
  },
};
