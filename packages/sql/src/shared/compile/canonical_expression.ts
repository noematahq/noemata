import { NodeRead } from '../node_read.ts';
import type { QueryBinaryOperator, QueryExpressionNode, QueryNode } from '../query_node.ts';
import { isQueryExpressionNode, q } from '../query_node.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import type { NodeContext } from '../node_context.ts';
import { mapChildrenIn } from '../template_rewrite.ts';
import { structuralOrder } from './with_entries.ts';

/**
 * A dialect's rules for comparing definitions. Each rule must hold for every
 * operand type the dialect accepts: a rule that holds only for some types
 * makes two definitions share a form while returning different values.
 */
export interface CanonicalRules {
  /**
   * Returns the node the dialect reads as the same expression in one
   * spelling, such as ClickHouse's `ifNull(a, b)` as `coalesce(a, b)`, or
   * `node` itself when it has one spelling. Opaque `raw` text reaches this
   * rule too; a `raw` result is kept as it is.
   */
  spelling(node: QueryExpressionNode): QueryExpressionNode;
  /** Whether `left operator right` and `right operator left` return the same value and type. */
  commutes(
    operator: QueryBinaryOperator,
    left: QueryExpressionNode,
    right: QueryExpressionNode,
  ): boolean;
  /** Whether chains of `operator` may be flattened and their operands reordered. */
  reorders(operator: QueryBinaryOperator): boolean;
}

/** Rules that reorder nothing, for a dialect whose operator semantics are unverified. */
export const NO_REORDERING: CanonicalRules = {
  spelling: (node) => node,
  commutes: () => false,
  reorders: () => false,
};

/**
 * Returns the form of `value` used to compare definitions: `native` wrappers
 * removed, spellings normalized by `rules.spelling`, operands ordered where
 * `rules.commutes`, and chains flattened and ordered where `rules.reorders`.
 * Two definitions are the same when their forms have the same structural
 * key. Subtrees already in their form keep their object identity. An
 * invocation's form is computed from its prepared body read through its
 * arguments, so no bound tree is built, and returned inside invocations where
 * it keeps a slot.
 */
export function canonicalExpression(
  value: QueryExpressionNode,
  rules: CanonicalRules,
): QueryExpressionNode {
  const read = NodeRead.of(value);
  const form = formIn(read, rules);
  return read.node === value ? form : (read.environment.wrap(form) as QueryExpressionNode);
}

/**
 * The form of a node read in an environment, which reads the same in that
 * environment. The forms of its operands read the same anywhere.
 */
function formIn(read: NodeRead<QueryExpressionNode>, rules: CanonicalRules): QueryExpressionNode {
  const semantic = read.view() as NodeRead<QueryExpressionNode>;
  if (semantic.node !== read.node) {
    return operandForm(semantic, rules);
  }
  const value = read.node;
  const node = rules.spelling(value);
  if (node.kind === 'syntax' || node.kind === 'param') {
    return node;
  }
  if (node !== value) {
    return operandForm(NodeRead.of(node, read.environment), rules);
  }
  if (read.is('binary')) {
    const { operator } = read.node.body;
    if (rules.reorders(operator)) {
      const operands = chain(read, operator)
        .map((operand): [string, QueryExpressionNode] => {
          const form = operandForm(operand, rules);
          return [structuralOrder(form), form];
        })
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([, form]) => form);
      return isChainOf(read.node, operator, operands)
        ? read.node
        : operands.reduce((left, right) => q.uncached.binary(left, operator, right));
    }
    const left = operandForm(read.field('left'), rules);
    const right = operandForm(read.field('right'), rules);
    if (rules.commutes(operator, left, right) && structuralOrder(left) > structuralOrder(right)) {
      return q.uncached.binary(right, operator, left);
    }
    return left === read.node.body.left && right === read.node.body.right
      ? read.node
      : q.uncached.binary(left, operator, right);
  }
  return mapChildrenIn(value, read.environment, (child, environment) =>
    childForm(child, environment, rules),
  );
}

/** The form of a child that `mapChildrenIn` reads in `environment`, or its children's forms for a node outside expressions. */
function childForm(child: QueryNode, environment: NodeContext, rules: CanonicalRules): QueryNode {
  if (QuerySlotNode.is(child)) {
    return child;
  }
  return isQueryExpressionNode(child)
    ? operandForm(NodeRead.of(child, environment), rules)
    : mapChildrenIn(child, environment, (inner, innerEnvironment) =>
        childForm(inner, innerEnvironment, rules),
      );
}

/**
 * The form of an operand read in an environment, as a node that reads the
 * same anywhere: the operand's own form when it holds no slot, and otherwise
 * its form inside invocations.
 */
function operandForm(
  read: NodeRead<QueryExpressionNode>,
  rules: CanonicalRules,
): QueryExpressionNode {
  return read.node.holdsSlot
    ? (read.environment.wrap(formIn(read, rules)) as QueryExpressionNode)
    : canonicalExpression(read.node, rules);
}

/** The operands of a chain of `operator`, through native forms, invocations, and nested chains. */
function chain(
  read: NodeRead<QueryExpressionNode>,
  operator: QueryBinaryOperator,
): NodeRead<QueryExpressionNode>[] {
  const current = read.view() as NodeRead<QueryExpressionNode>;
  if (current.is('binary') && sameOperator(current.node.body.operator, operator)) {
    return [...chain(current.field('left'), operator), ...chain(current.field('right'), operator)];
  }
  return [current];
}

/**
 * Whether `node` is the chain of `operator` that a left fold of `operands`
 * builds: `((a op b) op c)` over the operand nodes themselves, in order.
 */
function isChainOf(
  node: QueryExpressionNode,
  operator: QueryBinaryOperator,
  operands: readonly QueryExpressionNode[],
): boolean {
  let current = node;
  for (let index = operands.length - 1; index > 0; index--) {
    if (
      current.kind !== 'binary' ||
      !sameOperator(current.body.operator, operator) ||
      current.body.right !== operands[index]
    ) {
      return false;
    }
    current = current.body.left;
  }
  return current === operands[0];
}

function sameOperator(a: QueryBinaryOperator, b: QueryBinaryOperator): boolean {
  return Object.keys(a)[0] === Object.keys(b)[0];
}
