import type { QueryExpressionNode, QueryNode } from '../query_node.ts';
import { isQueryExpressionNode } from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import { nodeAccounting } from '../node_accounting.ts';
import { ALL_NODE_KINDS } from '../node_kinds.ts';
import { mapNodes } from '../query_node_base.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import { NodeContext } from '../node_context.ts';
import { mapChildrenIn, rewriteRead, type EnvironmentRewrite } from '../template_rewrite.ts';

/**
 * Returns the expression that replaces `node`, or `undefined` to keep the
 * node and rewrite its operands. `node` reads the same outside the template
 * environment it was read in (see `NodeContext.wrap`): a node that
 * holds a slot arrives inside invocations, so its keys and analysis read the
 * slot values. `read` is the node as read in that environment; a rewrite
 * that tests the kind of a node other than a leaf, or reads its fields,
 * reads them from `read`.
 */
export type ExpressionRewrite = (
  node: QueryExpressionNode,
  read: NodeRead<QueryExpressionNode>,
) => QueryExpressionNode | undefined;

/**
 * Returns the expression that replaces the node `read` reads, or `undefined`
 * to keep the node and rewrite its operands. `read.wrapped()` is the node an
 * {@link ExpressionRewrite} receives.
 */
export type ExpressionReadRewrite = (
  read: NodeRead<QueryExpressionNode>,
) => QueryExpressionNode | undefined;

/**
 * The rewrite an expression walk applies: an {@link ExpressionRewrite}, for
 * which the walk wraps each visited node that holds a slot in new
 * invocations, or `{ read }`, which receives only the read and builds no node
 * for an expression it keeps. `kinds`, a set of `NodeKinds` groups, names the
 * groups of the nodes `read` replaces: the walk keeps every subtree whose
 * kinds have none of them, and no text or slot, without reading it.
 */
export type ExpressionRewriter =
  ExpressionRewrite | { readonly read: ExpressionReadRewrite; readonly kinds?: number };

/** Query nodes whose `FROM` clauses are outside the enclosing expression. */
const QUERIES: ReadonlySet<string> = new Set(['select', 'set_operation', 'values']);

/**
 * Rewrites an expression from its root down. `rewrite` sees each expression
 * before its operands. Unchanged subtrees keep their object identity. A
 * `native` node whose wrapped node changes is replaced by the rewritten node,
 * since its form spells an equivalent of the old node. An invocation is
 * rewritten through its prepared body and arguments (see `rewriteRead`), so
 * no bound tree is built: unchanged slots stay, and a changed body keeps the
 * template and its arguments.
 */
export function rewriteExpression(
  node: QueryExpressionNode,
  rewrite: ExpressionRewriter,
): QueryExpressionNode {
  return rewriteExpressionIn(node, rewrite, NodeContext.empty);
}

/** {@link rewriteExpression} of `node` read in `environment`. */
export function rewriteExpressionIn(
  node: QueryExpressionNode,
  rewrite: ExpressionRewriter,
  environment: NodeContext,
): QueryExpressionNode {
  const count: VisitCount = { visited: 0 };
  const kinds = rewriteKinds(rewrite);
  const rewritten = rewriteRead(node, environment, expressionRewrite(rewrite, count, kinds), kinds);
  nodeAccounting?.recordTraversal(null, count.visited);
  nodeAccounting?.recordRewrite(null, rewritten === node);
  return rewritten as QueryExpressionNode;
}

/**
 * Rewrites each expression inside `value`, such as the clauses of a select,
 * with {@link rewriteExpression}. Returns `value` itself when nothing changes.
 * `value` is read in `environment`.
 */
export function rewriteExpressionsIn<T>(
  value: T,
  rewrite: ExpressionRewriter,
  environment: NodeContext = NodeContext.empty,
): T {
  const count: VisitCount = { visited: 0 };
  const kinds = rewriteKinds(rewrite);
  const child = expressionRewrite(rewrite, count, kinds);
  const rewritten = mapNodes(
    value,
    (node) => rewriteRead(node as QueryNode, environment, child, kinds) as QueryNode,
    null,
  ) as T;
  nodeAccounting?.recordTraversal(null, count.visited);
  nodeAccounting?.recordRewrite(null, rewritten === value);
  return rewritten;
}

/** The nodes one expression rewrite has visited, for node accounting. */
interface VisitCount {
  visited: number;
}

/** The groups whose nodes `rewrite` replaces; every group for a rewrite that names none. */
function rewriteKinds(rewrite: ExpressionRewriter): number {
  return typeof rewrite === 'function' ? ALL_NODE_KINDS : (rewrite.kinds ?? ALL_NODE_KINDS);
}

/**
 * The node rewrite {@link rewriteRead} applies for `rewrite` with `kinds`,
 * counting the visited nodes in `count`.
 */
function expressionRewrite(
  rewrite: ExpressionRewriter,
  count: VisitCount,
  kinds: number,
): EnvironmentRewrite {
  const replace: ExpressionReadRewrite =
    typeof rewrite === 'function' ? (read) => rewrite(read.wrapped(), read) : rewrite.read;
  const visit: EnvironmentRewrite = (node, environment) => {
    count.visited++;
    // A slot that no entered invocation declares has no value to rewrite.
    if (QuerySlotNode.is(node)) {
      return node;
    }
    if (isQueryExpressionNode(node)) {
      const replaced = replace(NodeRead.of(node, environment));
      if (replaced !== undefined) {
        return replaced;
      }
      if (node.kind === 'native') {
        const inner = rewriteRead(node.body.node, environment, visit, kinds) as QueryNode;
        return inner === node.body.node ? node : inner;
      }
      return mapChildrenIn(node, environment, visit, kinds);
    }
    return QUERIES.has(node.kind) ? node : mapChildrenIn(node, environment, visit, kinds);
  };
  return visit;
}
