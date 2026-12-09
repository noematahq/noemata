import { ALL_NODE_KINDS, ENTERED_NODE_KINDS } from './node_kinds.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import type { QueryNode } from './query_node.ts';
import { QueryNodeBase, type QueryChildMap } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import type { NodeContext } from './node_context.ts';

/** Rewrites a node that is neither a slot nor an invocation, read in `environment`. */
export type EnvironmentRewrite = (node: QueryNode, environment: NodeContext) => QueryNode;

/**
 * `node`, read in `environment`, with `rewrite` applied to the node it reads
 * as, so that no bound tree is built:
 *
 * - A slot that an entered invocation declares rewrites its value in the
 *   environment the value is read in. The slot stays when the value is
 *   unchanged; otherwise the rewritten value takes its place. A list slot's
 *   value, an array or a list node, is rewritten element by element, and a
 *   changed list replaces the slot in the list around it as an array (see
 *   `mapNodes`). A slot bound to `undefined` stays.
 * - An invocation rewrites its prepared body in the environment it enters.
 *   It stays when the body is unchanged, and is otherwise an invocation of
 *   the same template and arguments over the rewritten body, or the body
 *   itself when it holds no slot.
 * - A parsed text leaf rewrites its parse. It stays when the parse is
 *   unchanged; otherwise the rewritten parse takes its place.
 * - Any other node, and a slot that no entered invocation declares, is
 *   `rewrite(node, environment)`.
 *
 * Slots are unique to the template instance that declared them, so a value
 * rewritten in an outer environment reads the same in place of the slot.
 *
 * With `kinds`, a set of `NodeKinds` groups, a node other than a slot whose
 * kinds have none of them, and no text or slot, is kept without a call of
 * `rewrite`; see `node_visit.ts`.
 */
export function rewriteRead(
  node: QueryNode,
  environment: NodeContext,
  rewrite: EnvironmentRewrite,
  kinds: number = ALL_NODE_KINDS,
): QueryNode | readonly QueryNode[] {
  if (QuerySlotNode.is(node)) {
    const resolved = environment.resolve(node);
    if (resolved === undefined) {
      return rewrite(node, environment);
    }
    const { value, environment: outer } = resolved;
    const list = QueryListNode.elementsOf(value);
    if (list !== undefined) {
      let changed = false;
      const elements: QueryNode[] = [];
      for (const element of list) {
        const next = rewriteRead(element, outer, rewrite, kinds);
        if (Array.isArray(next)) {
          changed = true;
          elements.push(...(next as readonly QueryNode[]));
        } else {
          changed ||= next !== element;
          elements.push(next as QueryNode);
        }
      }
      return changed ? elements : node;
    }
    if (!(value instanceof Object) || !('kind' in value)) {
      return node;
    }
    const next = rewriteRead(value as QueryNode, outer, rewrite, kinds);
    return next === value ? node : next;
  }
  if (kinds !== ALL_NODE_KINDS && (node.kinds & (kinds | ENTERED_NODE_KINDS)) === 0) {
    return node;
  }
  if (QueryInvocationNode.is(node)) {
    const { prepared } = node;
    const next = rewriteRead(prepared, environment.enter(node), rewrite, kinds) as QueryNode;
    if (next === prepared) {
      return node;
    }
    return next.holdsSlot
      ? new QueryInvocationNode({
          template: node.template,
          prepared: next,
          arguments: node.arguments,
        })
      : next;
  }
  if (node.readsThrough) {
    // A node read as another without an environment: a parsed text leaf or an authored node.
    const read = QueryNodeBase.readsAsOf(node);
    if (read !== node) {
      const next = rewriteRead(read, environment, rewrite, kinds);
      return next === read ? node : next;
    }
  }
  return rewrite(node, environment);
}

/** The argument {@link mapChildrenIn} passes to `mapChildren`. */
interface ChildRewrite {
  readonly environment: NodeContext;
  readonly rewrite: EnvironmentRewrite;
  readonly kinds: number;
}

const rewriteChild: QueryChildMap<ChildRewrite> = (child, { environment, rewrite, kinds }) =>
  // A list for a list slot is spliced into the list around it by `mapNodes`.
  rewriteRead(child as QueryNode, environment, rewrite, kinds) as QueryNode;

/**
 * `node`, read in `environment`, with each child rewritten by
 * {@link rewriteRead} with `kinds`: the node itself when no child changes.
 */
export function mapChildrenIn<N extends QueryNode>(
  node: N,
  environment: NodeContext,
  rewrite: EnvironmentRewrite,
  kinds: number = ALL_NODE_KINDS,
): N {
  // `mapChildren` returns a node of the receiver's class.
  return node.mapChildren(rewriteChild, { environment, rewrite, kinds }) as N;
}
