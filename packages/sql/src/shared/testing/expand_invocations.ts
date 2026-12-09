import { QueryInvocationNode } from '../query_invocation_node.ts';
import { queryNodeClass } from '../query_node.ts';
import { QueryNodeBase, mapNodes } from '../query_node_base.ts';
import { substituteSlots } from '../substitute_slots.ts';
import { NodeContext } from '../node_context.ts';

/**
 * `value` with each template invocation replaced by its bound tree, at any
 * depth, for tests that compare results with trees built without templates.
 */
export function expandInvocations<T>(value: T): T {
  return expand(value) as T;
}

function expand(value: unknown): unknown {
  if (QueryInvocationNode.is(value)) {
    return expand(substituteSlots(value.prepared, NodeContext.empty.enter(value)));
  }
  if (value instanceof QueryNodeBase) {
    const body = mapNodes(
      value.body,
      (child) => expand(child) as QueryNodeBase<string, unknown>,
      null,
    );
    if (body === value.body) {
      return value;
    }
    const NodeClass = queryNodeClass(value.kind, value.body);
    return new NodeClass(body);
  }
  return mapNodes(value, (child) => expand(child) as QueryNodeBase<string, unknown>, null);
}
