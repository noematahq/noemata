import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QuerySubscriptNode, QueryExpressionNode } from '@noemata/sql/query_node.ts';

/** The unqualified physical column on which a lookup operates. */
function subscriptBase(node: NodeRead<QuerySubscriptNode>): string | undefined {
  const base = node.field('expression').view();
  return base.is('identifier') && typeof base.node.body === 'string' ? base.node.body : undefined;
}

/** The physical column a Map or array lookup reads, or `undefined` for any other expression. */
export function lookupBase(
  node: QueryExpressionNode | NodeRead<QueryExpressionNode>,
): string | undefined {
  const leaf = NodeRead.from(node).view();
  return leaf.is('subscript') ? subscriptBase(leaf) : undefined;
}
