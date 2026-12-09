import type { QueryNode } from './query_node.ts';
import type { QuerySlotNode } from './query_slot_node.ts';
import type { NodeContext } from './node_context.ts';

/**
 * The kinds that {@link QueryNodeBase.visit} never passes to a handler: an
 * authored node is visited as its expression.
 */
type UnvisitedKind = 'authored';

/**
 * The kinds a visit reads through: a slot reads as its value and an
 * invocation as its prepared body.
 */
type ContextKind = 'slot' | 'invocation';

/** A handler for each of `Kinds`, called with the node, the argument, and the context the node is read in. */
type Handlers<R, A, N extends QueryNode, Kinds extends string> = {
  readonly [K in Kinds]: (node: Extract<N, { kind: K }>, arg: A, context: NodeContext) => R;
};

/**
 * Handlers for the kinds in `N` that a visit with a context passes to a
 * handler (see `QueryNodeBase.visit`): every kind but an authored node, a
 * slot, and an invocation, which the visit reads through. A visitor over a
 * narrower union, such as `QueryRelationNode`, covers only that union's
 * kinds.
 *
 * A handler visits one node; the parts of a level are visited by
 * `visitLevel` (`level_frames.ts`) in a fixed order: the `WITH` entries in
 * written order, then a select's `FROM`, then its clauses (the select
 * list, `WHERE`, `GROUP BY`, `HAVING`, named windows, `ORDER BY`, the row
 * counts), or a set
 * operation's arms. Each part is read in the level frame that answers its
 * names, so a handler of a clause can rely on the sources being bound.
 */
export type QueryNodeVisitor<R, A, N extends QueryNode = QueryNode> = Handlers<
  R,
  A,
  N,
  Exclude<N['kind'], UnvisitedKind | ContextKind>
> & {
  /**
   * Called for a slot that no invocation entered in the context declares, as
   * in a prepared body read on its own. Without it, such a slot reaches no
   * handler, and the visit throws `TransparentVisitError`.
   */
  readonly unbound?: (slot: QuerySlotNode, arg: A, context: NodeContext) => R;
};
