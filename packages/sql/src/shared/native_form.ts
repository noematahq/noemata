import { InvocationWalkError } from './invocation_walk_error.ts';
import type { QueryInvocationNode } from './query_invocation_node.ts';
import type { QueryExpressionNode, QueryNativeNode } from './query_node.ts';

/**
 * Returns the semantic expression behind native spellings. A node that may
 * be or hold a template invocation is read with `NodeRead.view` instead;
 * this function throws on an invocation.
 */
export function view(
  node: QueryExpressionNode,
): Exclude<QueryExpressionNode, QueryNativeNode | QueryInvocationNode<QueryExpressionNode>> {
  let current = node;
  while (current.kind === 'native' || current.kind === 'invocation') {
    if (current.kind === 'invocation') {
      throw new InvocationWalkError('view');
    }
    current = current.body.node;
  }
  return current;
}
