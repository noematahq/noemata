import { QueryInvocationNode } from '../query_invocation_node.ts';
import type { QueryNode } from '../query_node.ts';
import { substituteSlots } from '../substitute_slots.ts';
import { NodeContext } from '../node_context.ts';

/**
 * The bound root of `node` for tests that compare it with a tree built
 * without templates: each invocation at the root replaced by its prepared
 * body with its slots substituted, until the root is not an invocation.
 * Nested invocations below the root are kept.
 */
export function invocationRoot<N extends QueryNode>(node: N): Exclude<N, QueryInvocationNode> {
  let current: QueryNode = node;
  while (QueryInvocationNode.is(current)) {
    current = substituteSlots(current.prepared, NodeContext.empty.enter(current)) as QueryNode;
  }
  return current as Exclude<N, QueryInvocationNode>;
}
