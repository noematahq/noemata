import type { NodeContext } from './node_context.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import type { QueryLevelNode, QueryNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';

/**
 * Where a name is read, which decides the bindings that can answer it:
 * - `relation`: a table name in a `FROM` clause, answered by a CTE, or by a
 *   `WITH` scalar under {@link LevelScoping.scalarHidesCTE}.
 * - `qualifier`: the qualifier of a qualified name, answered by a `FROM`
 *   source: an aliased relation's alias or a table's name.
 * - `expression`: an unqualified name in a clause, answered by a select alias
 *   or a `WITH` scalar, in the order the dialect's {@link LevelScoping} gives.
 * - `window`: the name in an `OVER` clause, answered by a named window.
 */
export type NameNamespace = 'relation' | 'qualifier' | 'expression' | 'window';

/** A binding that answers an unqualified name in an expression. */
export type ExpressionBindingKind = 'alias' | 'with';

/** A dialect's rules for the names a level binds. */
export interface LevelScoping {
  /**
   * The bindings of one level that answer an unqualified name in its own
   * clauses, first match first.
   */
  readonly expression: readonly ExpressionBindingKind[];
  /**
   * The bindings of an enclosing level that answer an unqualified name in a
   * nested level.
   */
  readonly enclosingExpression: readonly ExpressionBindingKind[];
  /**
   * Whether a qualifier names a table of a qualified path by the path's last
   * part as well as by the whole path, so `t.x` reads `db.t`.
   */
  readonly qualifiesByLastPart: boolean;
  /**
   * Whether a `WITH` scalar answers a table name of the levels inside its
   * level, so it hides a CTE of the same name in an enclosing level.
   */
  readonly scalarHidesCTE: boolean;
}

/**
 * The rules of standard SQL, which a dialect without its own rules uses: a
 * select alias answers no name in the level's other clauses, a `WITH` scalar
 * answers names in its level and the levels inside it, a qualifier names a
 * table by its whole path, and a `WITH` scalar hides an enclosing CTE of the
 * same name.
 */
export const STANDARD_SCOPING: LevelScoping = {
  expression: ['with'],
  enclosingExpression: ['with'],
  qualifiesByLastPart: false,
  scalarHidesCTE: true,
};

/**
 * The binding that answers a name: the node that binds it (a CTE, a `WITH`
 * scalar, an aliased select item, a `FROM` source, or a named window), the
 * context to read that node in, and the level frame it belongs to. A lookup
 * that finds no binding returns `undefined`: the name is a column of a
 * source, or nothing the levels bind.
 */
export interface NameBinding {
  readonly binding: QueryNode;
  readonly context: NodeContext;
  readonly frame: NodeContext;
}

/**
 * The binding that answers `name` read in `context`: the innermost level
 * frame that binds it in `namespace` under `scoping`. The search allocates
 * nothing for a node that reads as itself; an answer allocates its
 * {@link NameBinding}.
 */
export function lookupName(
  context: NodeContext,
  name: string,
  namespace: NameNamespace,
  scoping: LevelScoping,
): NameBinding | undefined {
  let innermost = true;
  for (let frame = context.frame; frame !== null; frame = frame.enclosingFrame) {
    const level = frame.level!;
    if (namespace === 'expression') {
      for (const kind of innermost ? scoping.expression : scoping.enclosingExpression) {
        const found = expressionBinding(frame, name, kind);
        if (found !== undefined) {
          return found;
        }
      }
    } else {
      const found = frameBinding(frame, level, name, namespace, scoping);
      if (found !== undefined) {
        return found;
      }
    }
    innermost = false;
  }
  return undefined;
}

/**
 * Every binding that answers `name` in `namespace`, innermost first: the
 * answer of {@link lookupName} followed by the bindings it shadows, in this
 * level and the levels around it. A caller that refuses an ambiguous or
 * shadowed name reads it; the list is empty when nothing binds the name.
 */
export function nameBindings(
  context: NodeContext,
  name: string,
  namespace: NameNamespace,
  scoping: LevelScoping,
): NameBinding[] {
  const bindings: NameBinding[] = [];
  let innermost = true;
  for (let frame = context.frame; frame !== null; frame = frame.enclosingFrame) {
    const level = frame.level!;
    if (namespace === 'expression') {
      for (const kind of innermost ? scoping.expression : scoping.enclosingExpression) {
        const found = expressionBinding(frame, name, kind);
        if (found !== undefined) {
          bindings.push(found);
        }
      }
    } else {
      const found = frameBinding(frame, level, name, namespace, scoping);
      if (found !== undefined) {
        bindings.push(found);
      }
    }
    innermost = false;
  }
  return bindings;
}

/** The binding of `kind` that `frame` has for the expression name `name`. */
function expressionBinding(
  frame: NodeContext,
  name: string,
  kind: ExpressionBindingKind,
): NameBinding | undefined {
  const { aliases, scalars } = frame.expressionBindings;
  const listed = kind === 'with' ? scalars : aliases;
  const index = listed.names.indexOf(name);
  return index === -1 ? undefined : listed.bindings[index];
}

/**
 * The bindings of one kind that a level frame lists, in written order: the
 * name each binds, and the binding at the same index. A name bound twice
 * answers its first binding.
 */
export interface ListedBindings {
  readonly names: readonly string[];
  readonly bindings: readonly NameBinding[];
}

/**
 * The bindings that answer expression names in a level frame: the aliased
 * select items of a select's `'clauses'` frame, since a select alias answers
 * names in the level's clauses only, and the level's `WITH` scalars.
 */
export interface ExpressionBindings {
  readonly aliases: ListedBindings;
  readonly scalars: ListedBindings;
}

/** The kinds of the nodes that bind expression names: `WITH` scalars and aliased select items. */
type ExpressionListKind = 'cse' | 'aliased_select_item';

/** {@link ListedBindings} while they are listed. */
interface BindingList {
  readonly names: string[];
  readonly bindings: NameBinding[];
}

/**
 * The {@link ExpressionBindings} of the level frame `frame`, read through the
 * slots and invocations of its lists in the frame. They depend only on the
 * frame's level, part and invocations, which the frame fixes.
 */
export function listExpressionBindings(frame: NodeContext): ExpressionBindings {
  const level = frame.level!;
  const aliases: BindingList = { names: [], bindings: [] };
  if (frame.part === 'clauses' && level.kind === 'select') {
    collectBindings(frame, frame, level.body.items, 'aliased_select_item', aliases);
  }
  const scalars: BindingList = { names: [], bindings: [] };
  const entries = level.body.with?.entries;
  if (entries !== undefined) {
    collectBindings(frame, frame, entries, 'cse', scalars);
  }
  return { aliases, scalars };
}

/** Every binding of `kind` in `list`, read in `context`, in order (see {@link listBinding}). */
function collectBindings(
  frame: NodeContext,
  context: NodeContext,
  list: unknown,
  kind: ExpressionListKind,
  into: BindingList,
): void {
  if (QuerySlotNode.is(list)) {
    const declaring = context.declaring(list);
    if (declaring !== undefined) {
      collectBindings(
        frame,
        context.valueContext(declaring),
        declaring.arguments[list.body.index],
        kind,
        into,
      );
    }
    return;
  }
  const elements = list === undefined ? undefined : QueryListNode.elementsOf(list);
  if (elements === undefined) {
    if (list instanceof QueryNodeBase) {
      collectEntry(frame, context, list as QueryNode, kind, into);
    }
    return;
  }
  for (const element of elements) {
    if (QuerySlotNode.is(element)) {
      collectBindings(frame, context, element, kind, into);
    } else {
      collectEntry(frame, context, element, kind, into);
    }
  }
}

/** `node`, read in `context`, when it is a node of `kind` that binds a name (see {@link entryBinding}). */
function collectEntry(
  frame: NodeContext,
  context: NodeContext,
  node: QueryNode,
  kind: ExpressionListKind,
  into: BindingList,
): void {
  if (node.readsThrough) {
    if (QuerySlotNode.is(node)) {
      collectBindings(frame, context, node, kind, into);
      return;
    }
    if (QueryInvocationNode.is(node)) {
      collectEntry(frame, context.enter(node), node.prepared, kind, into);
      return;
    }
    const next = QueryNodeBase.readsAsOf(node);
    if (next !== node) {
      collectEntry(frame, context, next, kind, into);
    }
    return;
  }
  if (node.kind !== kind) {
    return;
  }
  // A node of a binding kind names its binding in its alias or its name.
  const binding = (node as { body: { alias?: QueryNode; name?: QueryNode } }).body;
  const name = bindingName(context, binding.alias ?? binding.name!);
  if (name !== undefined) {
    into.names.push(name);
    into.bindings.push({ binding: node, context, frame });
  }
}

/** The binding that `level`'s frame has for `name` in a namespace other than `expression`. */
function frameBinding(
  frame: NodeContext,
  level: QueryLevelNode,
  name: string,
  namespace: Exclude<NameNamespace, 'expression'>,
  scoping: LevelScoping,
): NameBinding | undefined {
  if (namespace === 'relation') {
    return withBinding(frame, level, name, scoping.scalarHidesCTE ? 'with_entry' : 'cte');
  }
  if (level.kind !== 'select') {
    // A set operation binds no source and no window of its own.
    return undefined;
  }
  if (namespace === 'window') {
    return listBinding(frame, frame, level.body.named_windows, name, 'named_window');
  }
  // A level's `FROM` sources do not see one another.
  return frame.part === 'sources'
    ? undefined
    : sourceBinding(frame, frame, level.body.from, name, scoping);
}

/** The `WITH` entry of `kind` that `level` names `name`. */
function withBinding(
  frame: NodeContext,
  level: QueryLevelNode,
  name: string,
  kind: 'cte' | 'with_entry',
): NameBinding | undefined {
  const entries = level.body.with?.entries;
  return entries === undefined ? undefined : listBinding(frame, frame, entries, name, kind);
}

/**
 * The kinds of the nodes in a level's lists that bind a name; `with_entry`
 * is a CTE or a `WITH` scalar.
 */
type ListBindingKind = 'cte' | 'with_entry' | 'named_window';

/**
 * The node of `kind` in `list`, read in `context`, whose binding name is
 * `name`. A list slot, as the whole list or as an element, contributes the
 * elements of its value, each read in the context its value is read in.
 */
function listBinding(
  frame: NodeContext,
  context: NodeContext,
  list: unknown,
  name: string,
  kind: ListBindingKind,
): NameBinding | undefined {
  if (QuerySlotNode.is(list)) {
    const declaring = context.declaring(list);
    return declaring === undefined
      ? undefined
      : listBinding(
          frame,
          context.valueContext(declaring),
          declaring.arguments[list.body.index],
          name,
          kind,
        );
  }
  const elements = list === undefined ? undefined : QueryListNode.elementsOf(list);
  if (elements === undefined) {
    return list instanceof QueryNodeBase
      ? entryBinding(frame, context, list as QueryNode, name, kind)
      : undefined;
  }
  for (const element of elements) {
    const found = QuerySlotNode.is(element)
      ? listBinding(frame, context, element, name, kind)
      : entryBinding(frame, context, element, name, kind);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** `node`, read in `context`, when it is a node of `kind` that binds `name`. */
function entryBinding(
  frame: NodeContext,
  context: NodeContext,
  node: QueryNode,
  name: string,
  kind: ListBindingKind,
): NameBinding | undefined {
  if (node.readsThrough) {
    if (QuerySlotNode.is(node)) {
      return listBinding(frame, context, node, name, kind);
    }
    if (QueryInvocationNode.is(node)) {
      return entryBinding(frame, context.enter(node), node.prepared, name, kind);
    }
    const next = QueryNodeBase.readsAsOf(node);
    return next === node ? undefined : entryBinding(frame, context, next, name, kind);
  }
  if (kind === 'with_entry' ? node.kind !== 'cte' && node.kind !== 'cse' : node.kind !== kind) {
    return undefined;
  }
  // A node of a binding kind names its binding in its alias or its name.
  const binding = (node as { body: { alias?: QueryNode; name?: QueryNode } }).body;
  return bindingName(context, binding.alias ?? binding.name!) === name
    ? { binding: node, context, frame }
    : undefined;
}

/** The `FROM` source of `relation`, read in `context`, that `name` qualifies. */
function sourceBinding(
  frame: NodeContext,
  context: NodeContext,
  relation: QueryNode | undefined,
  name: string,
  scoping: LevelScoping,
): NameBinding | undefined {
  if (relation === undefined) {
    return undefined;
  }
  if (relation.readsThrough) {
    if (QuerySlotNode.is(relation)) {
      const declaring = context.declaring(relation);
      const value = declaring?.arguments[relation.body.index];
      return value instanceof QueryNodeBase
        ? sourceBinding(frame, context.valueContext(declaring!), value as QueryNode, name, scoping)
        : undefined;
    }
    if (QueryInvocationNode.is(relation)) {
      return sourceBinding(frame, context.enter(relation), relation.prepared, name, scoping);
    }
    const next = QueryNodeBase.readsAsOf(relation);
    return next === relation ? undefined : sourceBinding(frame, context, next, name, scoping);
  }
  switch (relation.kind) {
    case 'aliased_relation':
      return bindingName(context, relation.body.alias) === name
        ? { binding: relation, context, frame }
        : undefined;
    case 'identifier': {
      const path = relation.body;
      const matches = Array.isArray(path)
        ? path.join('.') === name || (scoping.qualifiesByLastPart && path.at(-1) === name)
        : path === name;
      return matches ? { binding: relation, context, frame } : undefined;
    }
    case 'join': {
      const join = relation.body;
      const sides =
        'cross' in join
          ? join.cross
          : 'inner' in join
            ? join.inner
            : 'left' in join
              ? join.left
              : 'right' in join
                ? join.right
                : join.full;
      return (
        sourceBinding(frame, context, sides.left, name, scoping) ??
        sourceBinding(frame, context, sides.right, name, scoping)
      );
    }
    default:
      return undefined;
  }
}

/** The name an unqualified identifier in a binding position spells, read in `context`. */
function bindingName(context: NodeContext, node: QueryNode): string | undefined {
  if (QuerySlotNode.is(node)) {
    const declaring = context.declaring(node);
    const value = declaring?.arguments[node.body.index];
    return value instanceof QueryNodeBase
      ? bindingName(context.valueContext(declaring!), value as QueryNode)
      : undefined;
  }
  return node.kind === 'identifier' && typeof node.body === 'string' ? node.body : undefined;
}

/** The clauses of a select after its `FROM`, in the order {@link visitLevel} visits them. */
export const SELECT_CLAUSES = [
  'items',
  'where',
  'group_by',
  'having',
  'named_windows',
  'order_by',
  'offset',
  'fetch',
] as const;

/** A clause of a select that {@link visitLevel} visits after the sources. */
export type SelectClause = (typeof SELECT_CLAUSES)[number];

/** The handlers {@link visitLevel} calls for the parts of a level, in its fixed order. */
export interface LevelVisitor<A> {
  /**
   * Each `WITH` entry, in written order, with the level's `'sources'` frame,
   * in which a `WITH` body sees the level's entries but not its sources, and
   * its `'clauses'` frame.
   */
  readonly withEntry: (
    entry: QueryNode,
    arg: A,
    sources: NodeContext,
    clauses: NodeContext,
  ) => void;
  /**
   * A select's `FROM` relation, with the `'sources'` frame its relations are
   * read in and the `'clauses'` frame its join conditions are read in.
   */
  readonly sources: (
    relation: QueryNode,
    arg: A,
    sources: NodeContext,
    clauses: NodeContext,
  ) => void;
  /** A select clause that is present, read in the level's `'clauses'` frame. */
  readonly clause: (clause: SelectClause, value: unknown, arg: A, clauses: NodeContext) => void;
  /** A set operation's left arm, then its right arm, read in the level's `'clauses'` frame. */
  readonly arm: (arm: QueryNode, side: 'left' | 'right', arg: A, clauses: NodeContext) => void;
}

/**
 * Visits the parts of `level`, read in `context`, in the order every level
 * walk relies on: the `WITH` entries in written order, then a select's `FROM`
 * relation, then its clauses in {@link SELECT_CLAUSES} order, or a set
 * operation's left and right arms. The visit enters the level's frames inside
 * the level frames of `context` (see `NodeContext.enterLevel`), so a handler
 * looks names up in the frame its part is read in. A handler visits
 * inside its part; the order of the parts is the visit's, not the handler's.
 * Entering a level allocates its `'clauses'` frame, and its `'sources'`
 * frame when it has `WITH` entries or a `FROM`.
 */
export function visitLevel<A>(
  level: QueryLevelNode,
  visitor: LevelVisitor<A>,
  arg: A,
  context: NodeContext,
): void {
  const clauses = context.enterLevel(level, 'clauses');
  const written = level.body.with?.entries;
  // A list slot in the entries' place reads as the entries of its value.
  const entries =
    written === undefined
      ? undefined
      : (QueryListNode.elementsOf(written) ?? context.splice(written));
  const from = level.kind === 'select' ? level.body.from : undefined;
  const sources =
    entries === undefined && from === undefined ? null : context.enterLevel(level, 'sources');
  if (entries !== undefined) {
    for (const entry of entries) {
      visitor.withEntry(entry, arg, sources!, clauses);
    }
  }
  if (level.kind === 'set_operation') {
    visitor.arm(level.body.left, 'left', arg, clauses);
    visitor.arm(level.body.right, 'right', arg, clauses);
    return;
  }
  if (from !== undefined) {
    visitor.sources(from, arg, sources!, clauses);
  }
  for (const clause of SELECT_CLAUSES) {
    const value = level.body[clause];
    if (value !== undefined) {
      visitor.clause(clause, value, arg, clauses);
    }
  }
}
