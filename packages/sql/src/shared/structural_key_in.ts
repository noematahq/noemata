import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { substituteFieldSlots, substituteSlots } from './substitute_slots.ts';
import type { NodeContext } from './node_context.ts';

/**
 * The structural key of the tree that {@link substituteSlots} builds from
 * `node` in `environment`, computed without building it. A node that holds
 * no slot writes its own structural key. A node that holds one hashes its
 * payload with its own slots replaced by their values, and each child that
 * holds a slot is keyed the same way. Only the nodes on paths to slots are
 * hashed again; the other children write the keys they keep.
 */
export function structuralKeyIn(
  node: QueryNodeBase<string, unknown>,
  environment: NodeContext,
): string {
  if (!node.holdsSlot) {
    return node.structuralKey;
  }
  if (QuerySlotNode.is(node)) {
    const resolved = environment.resolve(node);
    if (resolved === undefined) {
      return node.structuralKey;
    }
    if (!(resolved.value instanceof QueryNodeBase) || QueryListNode.is(resolved.value)) {
      throw new QueryTemplateError('A slot in a node position is bound to a list or a context.');
    }
    return structuralKeyIn(resolved.value, resolved.environment);
  }
  if (QueryInvocationNode.is(node)) {
    return structuralKeyIn(node.prepared, environment.enter(node));
  }
  if (node.kind === 'native') {
    // Substitution replaces a native node that holds a slot with its inner node.
    return structuralKeyIn(
      (node.body as { node: QueryNodeBase<string, unknown> }).node,
      environment,
    );
  }
  const inner = node.structuralNode;
  if (inner !== node) {
    return structuralKeyIn(inner, environment);
  }
  if (!node.writesPayload) {
    const bound = substituteSlots(node, environment) as QueryNodeBase<string, unknown>;
    return bound.structuralKey;
  }
  const NodeClass = node.constructor as typeof QueryNodeBase;
  return QueryNodeBase.structuralPayloadKey(
    node.keyKind,
    NodeClass.writePayload,
    substituteFieldSlots(node.body, environment),
    (child) => (child.holdsSlot ? structuralKeyIn(child, environment) : undefined),
  );
}

/**
 * The structural text of the tree that {@link substituteSlots} builds from
 * `node` in `environment`, written without building it: the text that
 * {@link structuralKeyIn} hashes. An invocation writes the text of its
 * prepared body read through its arguments.
 */
export function structuralTextIn(
  node: QueryNodeBase<string, unknown>,
  environment: NodeContext,
): string {
  if (QueryInvocationNode.is(node)) {
    return structuralTextIn(node.prepared, environment.enter(node));
  }
  if (QuerySlotNode.is(node)) {
    const resolved = environment.resolve(node);
    if (resolved === undefined) {
      return node.structuralText();
    }
    if (!(resolved.value instanceof QueryNodeBase) || QueryListNode.is(resolved.value)) {
      throw new QueryTemplateError('A slot in a node position is bound to a list or a context.');
    }
    return structuralTextIn(resolved.value, resolved.environment);
  }
  if (node.kind === 'native') {
    return structuralTextIn(
      (node.body as { node: QueryNodeBase<string, unknown> }).node,
      environment,
    );
  }
  const inner = node.structuralNode;
  if (inner !== node) {
    return structuralTextIn(inner, environment);
  }
  if (!node.holdsSlot) {
    return node.structuralText();
  }
  if (!node.writesPayload) {
    const bound = substituteSlots(node, environment) as QueryNodeBase<string, unknown>;
    return bound.structuralText();
  }
  const NodeClass = node.constructor as typeof QueryNodeBase;
  return QueryNodeBase.structuralPayloadText(
    node.keyKind,
    NodeClass.writePayload,
    substituteFieldSlots(node.body, environment),
    (child) => (child.holdsSlot ? structuralKeyIn(child, environment) : undefined),
  );
}
