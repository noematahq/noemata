import type {
  QueryNode,
  QueryRowCount,
  QuerySelectNode,
  QueryWindowFrameBound,
} from './query_node.ts';
import { QueryLeafNode, type QueryChildTest } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';

type QueryLeafKind =
  | 'param'
  | 'identifier'
  | 'literal'
  | 'syntax'
  | 'placeholder'
  | 'interval_literal'
  | 'select_star'
  | 'window_reference'
  | 'slot';

/** Whether `node` is of a kind that never has children. */
export function isQueryLeaf(node: QueryNode): node is Extract<QueryNode, { kind: QueryLeafKind }> {
  return node instanceof QueryLeafNode;
}

/** A select's child nodes in source order, with its FROM relation when `from` is set. */
export function selectChildren(
  select: QuerySelectNode['body'],
  options: { from: boolean },
): QueryNode[] {
  const children: QueryNode[] = [];
  someSelectChild(select, options.from, collectChild, children);
  return children;
}

/** Appends `child` to `children`, for {@link selectChildren}. */
function collectChild(child: QueryNode, children: QueryNode[]): boolean {
  children.push(child);
  return false;
}

/**
 * Whether `test` passes for a child of a select, testing the children in
 * source order, with its FROM relation when `from` is set.
 */
export function someSelectChild<A>(
  select: QuerySelectNode['body'],
  from: boolean,
  test: QueryChildTest<A>,
  arg: A,
): boolean {
  return (
    someOf(select.with?.entries, test, arg) ||
    someOf(select.items, test, arg) ||
    (from && someIn(select.from, test, arg)) ||
    someIn(select.where, test, arg) ||
    someIn(select.group_by, test, arg) ||
    someIn(select.having, test, arg) ||
    someOf(select.named_windows, test, arg) ||
    someOf(select.order_by, test, arg) ||
    someIn(rowCountNode(select.offset), test, arg) ||
    someIn(rowCountNode(select.fetch?.count), test, arg)
  );
}

/** Whether `test` passes for one of `nodes`, or for the list slot that stands in its place. */
export function someOf<A>(
  nodes: readonly QueryNode[] | undefined,
  test: QueryChildTest<A>,
  arg: A,
): boolean {
  if (nodes === undefined) {
    return false;
  }
  if (QuerySlotNode.is(nodes)) {
    return test(nodes, arg);
  }
  for (let index = 0; index < nodes.length; index++) {
    if (test(nodes[index]!, arg)) {
      return true;
    }
  }
  return false;
}

/** Whether `node` is present and `test` passes for it. */
export function someIn<A>(node: QueryNode | undefined, test: QueryChildTest<A>, arg: A): boolean {
  return node !== undefined && test(node, arg);
}

/** `nodes`, or the list slot that stands in its place as its one element. */
export function childList(nodes: readonly QueryNode[]): readonly QueryNode[] {
  return QuerySlotNode.is(nodes) ? [nodes] : nodes;
}

/** The node of a row count, or `undefined` for a number or no count. */
export function rowCountNode(count: QueryRowCount | undefined): QueryNode | undefined {
  return typeof count === 'number' ? undefined : count;
}

/** The offset expression of a window-frame bound, if it has one. */
export function boundOffset(bound: QueryWindowFrameBound): QueryNode | undefined {
  if ('preceding' in bound) {
    return bound.preceding.offset;
  }
  if ('following' in bound) {
    return bound.following.offset;
  }
  return undefined;
}
