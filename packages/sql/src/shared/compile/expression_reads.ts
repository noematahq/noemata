import type { NodeRead } from '../node_read.ts';
import { isQueryExpressionNode, type QueryExpressionNode } from '../query_node.ts';

/**
 * Returns `true` to read the operands of the expression it receives, and
 * `false` to skip them.
 */
export type ExpressionReadVisit = (expression: NodeRead<QueryExpressionNode>) => boolean;

/** Query nodes whose `FROM` clauses are outside the enclosing expression. */
const QUERIES: ReadonlySet<string> = new Set(['select', 'set_operation', 'values']);

/**
 * Calls `visit` with `expression` and each expression inside it, read in
 * their environments, from the root down: the expressions that
 * `rewriteExpression` hands to its rewrite, without the nodes inside a
 * select, set operation, or `VALUES`. A slot or an invocation reads as the
 * nodes it stands for, so `visit` receives neither.
 */
export function readExpressions(
  expression: NodeRead<QueryExpressionNode>,
  visit: ExpressionReadVisit,
): void {
  if (!visit(expression)) {
    return;
  }
  if (expression.is('native')) {
    readExpressions(expression.field('node'), visit);
    return;
  }
  for (const child of expression.children()) {
    readChild(child, visit);
  }
}

/**
 * Calls `visit` with each expression inside the children of `node`, read in
 * their environments, as {@link readExpressions} reads them: the expressions
 * that `rewriteExpressionsIn` hands to its rewrite for the node's body.
 */
export function readExpressionsIn(node: NodeRead, visit: ExpressionReadVisit): void {
  for (const child of node.children()) {
    readChild(child, visit);
  }
}

function readChild(child: NodeRead, visit: ExpressionReadVisit): void {
  if (isQueryExpressionNode(child.node)) {
    readExpressions(child as NodeRead<QueryExpressionNode>, visit);
    return;
  }
  if (QUERIES.has(child.kind)) {
    return;
  }
  for (const grandchild of child.children()) {
    readChild(grandchild, visit);
  }
}
