import { NodeRead } from '@noemata/sql/node_read.ts';
import {
  isQueryExpressionNode,
  type QueryExpressionNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';

/** Query nodes whose `FROM` clauses are outside the enclosing expression. */
const QUERIES: ReadonlySet<string> = new Set(['select', 'set_operation', 'values']);

/**
 * Called with the read of each expression; `true` skips the expression's
 * operands.
 */
export type ExpressionReadVisit = (read: NodeRead<QueryExpressionNode>) => boolean | void;

/**
 * Calls `visit` with the read of each expression in `nodes`, in the order
 * `rewriteExpression` visits them: an expression before its operands, the
 * expression inside a `native` node after that node, and no expression of a
 * nested query. Slots read as their values and invocations as their prepared
 * bodies, so no bound tree is built.
 */
export function forEachExpressionRead(
  nodes: readonly (QueryNode | NodeRead | undefined)[],
  visit: ExpressionReadVisit,
): void {
  for (const node of nodes) {
    if (node !== undefined) {
      visitChild(NodeRead.from(node), visit);
    }
  }
}

function visitChild(read: NodeRead, visit: ExpressionReadVisit): void {
  if (isQueryExpressionNode(read.node)) {
    // The read node is an expression, so the read reads one.
    visitExpression(read as NodeRead<QueryExpressionNode>, visit);
    return;
  }
  if (!QUERIES.has(read.kind)) {
    visitChildren(read, visit);
  }
}

function visitExpression(read: NodeRead<QueryExpressionNode>, visit: ExpressionReadVisit): void {
  if (visit(read) === true) {
    return;
  }
  if (read.is('native')) {
    visitExpression(read.field('node'), visit);
    return;
  }
  visitChildren(read, visit);
}

function visitChildren(read: NodeRead, visit: ExpressionReadVisit): void {
  for (const child of read.children()) {
    visitChild(child, visit);
  }
}
