/**
 * Groups of node kinds, one bit each. Every query node has a constant
 * bitset, `QueryNodeBase.kinds`, set when it is constructed: the groups of
 * the node itself and of every node below it. A traversal skips a subtree
 * whose bitset has none of the groups it handles (see `node_visit.ts`).
 *
 * Text leaves carry {@link NodeKinds.text} and no other group from their
 * text: a leaf's parse is stored on it after construction, and the parse
 * node has its own bitset. A traversal therefore enters every subtree with
 * text, and reads a leaf's parse, or parses it first, before it looks inside.
 *
 * An invocation carries the groups of its prepared body, without the body's
 * own slots, and the groups of its arguments. A list slot carries only
 * {@link NodeKinds.slot}; its value's groups are on the invocation that binds it.
 */
export const NodeKinds = {
  /** An unqualified identifier: a column, alias, CTE, or window name. */
  identifier: 1 << 0,
  /** A qualified identifier: a path of two or more names. */
  qualifiedIdentifier: 1 << 1,
  /** A bound parameter. */
  param: 1 << 2,
  /** A `{name:Type}` placeholder node, or an interval literal whose count is one. */
  placeholder: 1 << 3,
  /** A text leaf. */
  text: 1 << 4,
  /** A slot node. */
  slot: 1 << 5,
  /** A template invocation. */
  invocation: 1 << 6,
  /** A macro, a measure included. */
  macro: 1 << 7,
  /** A measure. */
  measure: 1 << 8,
  /** An aggregate call. */
  aggregate: 1 << 9,
  /** A window: `OVER`, a rendered window, a window specification, a named window, or a window reference. */
  window: 1 << 10,
  /** A query level: a select, a set operation, or `VALUES`. */
  level: 1 << 11,
  /** A select or set operation that carries a level context or a context slot. */
  levelContext: 1 << 12,
  /** A scalar subquery, or an `IN` whose source is a subquery. */
  subquery: 1 << 13,
  /** A `*` select item. */
  selectStar: 1 << 14,
  /** A table function. */
  tableFunction: 1 << 15,
  /** A function call. */
  functionCall: 1 << 16,
  /** A native node, which marks an expression that its dialect wrote in another spelling. */
  native: 1 << 17,
  /** An authored expression. */
  authored: 1 << 18,
  /** A `WITH` entry: a CTE or a CSE. */
  withEntry: 1 << 19,
} as const;

/**
 * The groups a traversal enters whatever groups it looks for: text, because
 * a leaf's parse is not in its parent's kinds, and slots, because the nodes
 * of a prepared body do not hold the kinds of the values their slots read.
 */
export const ENTERED_NODE_KINDS = NodeKinds.text | NodeKinds.slot;

/** Every group of {@link NodeKinds}. */
export const ALL_NODE_KINDS = (1 << 20) - 1;
