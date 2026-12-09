import { NodeKinds } from '../node_kinds.ts';
import { visit, type VisitContext, type VisitPass } from '../node_visit.ts';
import {
  q,
  type QueryConditionalJoin,
  type QueryJoin,
  type QueryLevelNode,
  type QueryNode,
  type QueryQueryExpressionNode,
  type QueryRelationNode,
  type QueryRenderContext,
  type QuerySelectNode,
  type QuerySetOperationNode,
  type QueryUnaliasedRelationNode,
  type QueryWithClause,
  type QueryWithEntryNode,
  QueryCTENode,
  QueryAliasedRelationNode,
} from '../query_node.ts';
import { levelContextIn } from '../query_node.ts';
import { mapNodes } from '../query_node_base.ts';
import type { QueryNodeVisitor } from '../query_node_visitor.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import { NodeContext, type EnvironmentNode } from '../node_context.ts';
import { rewriteRead, type EnvironmentRewrite } from '../template_rewrite.ts';

/**
 * Compiles a nested level read in `environment`; `bound` holds the names the
 * enclosing `WITH` clauses define. The compiled level reads the same in
 * `environment`. A level that is a set-operation arm (`arm`) compiles to an
 * arm whose `WITH` is its own (see `isolatedSetOperationArm`).
 */
export type CompileNestedLevel = (
  level: QueryLevelNode,
  bound: ReadonlySet<string>,
  environment: NodeContext,
  arm: boolean,
) => QueryLevelNode;

/**
 * The level context field of a level that {@link mapNestedLevels} rebuilds:
 * the field as the level holds it, no field, or `context`.
 */
export type RebuiltLevelContext =
  | { readonly keep: Record<string, never> }
  | { readonly drop: Record<string, never> }
  | { readonly context: QueryRenderContext };

/**
 * Returns the context field a rebuilt level carries, given the context the
 * level carries read in its environment (see `levelContextIn`).
 */
export type RebuildLevelContext = (
  carried: QueryRenderContext | QuerySlotNode | undefined,
) => RebuiltLevelContext;

const KEEP_CONTEXT: RebuiltLevelContext = { keep: {} };

/** The {@link RebuildLevelContext} that keeps the field of each level. */
const keepContext: RebuildLevelContext = () => KEEP_CONTEXT;

/**
 * `body` with the context field `rebuilt` asks for, for a level read in
 * `environment`. A kept or replaced field keeps its position in the body.
 */
function withRebuiltContext<B extends { readonly context?: unknown }>(
  body: B,
  node: QueryLevelNode,
  environment: NodeContext,
  rebuilt: RebuildLevelContext,
): B {
  const field = rebuilt(levelContextIn(node, environment));
  if ('keep' in field) {
    return body;
  }
  if ('context' in field) {
    return { ...body, context: field.context };
  }
  const { context: _context, ...rest } = body;
  // The body without its context is a body of the same level kind.
  return rest as B;
}

/** The names a `WITH` clause binds: each CSE name and each CTE name. */
export function withEntryNames(clause: QueryWithClause | undefined): string[] {
  return withEntryNamesIn(clause, NodeContext.empty);
}

/** {@link withEntryNames} of a clause read in `environment`. */
export function withEntryNamesIn(
  clause: QueryWithClause | undefined,
  environment: NodeContext,
): string[] {
  return withEntriesIn(clause, environment).map(
    ({ node, environment: entry }) => entry.read(node.body.name).node.body as string,
  );
}

/** The entries of `clause` read in `environment`, each with the environment it is read in. */
function withEntriesIn(
  clause: QueryWithClause | undefined,
  environment: NodeContext,
): (EnvironmentNode & { node: QueryWithEntryNode })[] {
  return clause === undefined
    ? []
    : (environment.readList(clause.entries) as (EnvironmentNode & { node: QueryWithEntryNode })[]);
}

/** A CTE that a `WITH` clause binds. */
export interface BoundCTE {
  body: QueryNode;
  /** The column names the clause lists after the CTE's name, or `undefined` when it lists none. */
  columns: readonly string[] | undefined;
}

/** `bound` with the names `clause` binds. */
function boundWith(
  bound: ReadonlySet<string>,
  clause: QueryWithClause | undefined,
  environment: NodeContext,
): ReadonlySet<string> {
  const names = withEntryNamesIn(clause, environment);
  return names.length === 0 ? bound : new Set([...bound, ...names]);
}

/** Returns whether a query node carries its own render context. */
export function isNestedLevel(node: QueryNode): node is QueryLevelNode {
  return isNestedLevelIn(node, NodeContext.empty);
}

/** {@link isNestedLevel} of `node` read in `environment`, where a context slot reads its value. */
export function isNestedLevelIn(node: QueryNode, environment: NodeContext): boolean {
  return levelContextIn(node, environment) !== undefined;
}

/** Returns the child nodes outside nested compile levels. */
export function levelChildren(node: QueryNode): QueryNode[] {
  return levelChildReads(node, NodeContext.empty).map((read) => read.node);
}

/** A test of a node read in `environment`, with `arg` passed along the walk. */
export type LevelChildTest<A> = (node: QueryNode, environment: NodeContext, arg: A) => boolean;

/** What {@link someLevelChild} passes from a node to the reads of its children. */
interface LevelChildWalk<A> {
  readonly environment: NodeContext;
  readonly test: LevelChildTest<A>;
  readonly arg: A;
}

/**
 * Whether `test` passes for a child of `node` read in `environment` outside
 * nested compile levels; a slot or an invocation reads as the nodes it stands
 * for. Stops at the first child that passes.
 */
export function someLevelChild<A>(
  node: QueryNode,
  environment: NodeContext,
  test: LevelChildTest<A>,
  arg: A,
): boolean {
  const walk: LevelChildWalk<A> = { environment, test, arg };
  return node.someChild(someLevelRead<A>, walk);
}

function someLevelRead<A>(child: QueryNode, walk: LevelChildWalk<A>): boolean {
  return walk.environment.some(child, testLevelRead<A>, walk);
}

function testLevelRead<A>(
  read: QueryNode,
  environment: NodeContext,
  walk: LevelChildWalk<A>,
): boolean {
  return !isNestedLevelIn(read, environment) && walk.test(read, environment, walk.arg);
}

/**
 * The children of `node` read in `environment` outside nested compile
 * levels, each with the environment it is read in; a slot or an invocation
 * reads as the nodes it stands for.
 */
export function levelChildReads(node: QueryNode, environment: NodeContext): EnvironmentNode[] {
  const reads: EnvironmentNode[] = [];
  someLevelChild(node, environment, collectRead, reads);
  return reads;
}

function collectRead(node: QueryNode, environment: NodeContext, reads: EnvironmentNode[]): boolean {
  reads.push({ node, environment });
  return false;
}

/**
 * The number of nested levels reachable from `node` outside other nested
 * levels: the levels a compile of `node` must itself compile. `node` is read
 * in `environment`, and each child is counted by {@link nestedLevelCountAt}.
 */
export function nestedLevelCount(node: QueryNode, environment: NodeContext): number {
  const count: LevelCount = { levels: 0 };
  environment.someChild(node, countChildLevels, count);
  return count.levels;
}

function countChildLevels(child: QueryNode, environment: NodeContext, count: LevelCount): boolean {
  count.levels += nestedLevelCountAt(child, environment);
  return false;
}

/**
 * The nested levels that `node`, a child read in `environment`, is or holds
 * outside other nested levels.
 */
export function nestedLevelCountAt(node: QueryNode, environment: NodeContext): number {
  return visit(node, NESTED_LEVELS, { levels: 0 }, { environment }).levels;
}

/** The nested levels a {@link nestedLevelCountAt} walk has reached. */
interface LevelCount {
  levels: number;
}

/**
 * Counts each select or set operation whose level context, read through a
 * context slot, is present, and does not enter it.
 */
const NESTED_LEVELS: VisitPass<LevelCount> = {
  name: 'nestedLevelCount',
  kinds: NodeKinds.levelContext,
  enter: { select: countLevel, set_operation: countLevel },
};

function countLevel(level: QueryLevelNode, context: VisitContext<LevelCount>): void {
  if (context.levelContext(level) !== undefined) {
    context.state.levels++;
    context.skip();
  }
}

/**
 * Applies `compile` to nested levels in a select's sources or a set operation's
 * arms and `WITH` entries. `compile` receives the names bound by the `WITH`
 * clauses enclosing each level, `bound` included, so a level nested under a
 * user CTE or scalar reads that binding rather than defining the name itself.
 * A level that changes is rebuilt with the context field `rebuilt` returns,
 * by default its own; the nested levels mapped inside it keep theirs.
 */
export function mapNestedLevels(
  level: QueryLevelNode,
  compile: CompileNestedLevel,
  bound: ReadonlySet<string>,
  environment: NodeContext,
  rebuilt: RebuildLevelContext = keepContext,
): QueryLevelNode {
  return level.kind === 'select'
    ? mapSelectLevels(level, compile, bound, environment, rebuilt)
    : mapSetOperationLevels(level, compile, bound, environment, rebuilt);
}

/**
 * The `WITH` entries of a level read in `environment` with `compile` applied
 * to each CTE body that carries its own context, or `entries` itself when
 * none changes.
 */
function mapWithEntries(
  entries: readonly QueryWithEntryNode[],
  compile: CompileNestedLevel,
  inner: ReadonlySet<string>,
  environment: NodeContext,
): readonly QueryWithEntryNode[] {
  const entry: EnvironmentRewrite = (item, read) => {
    if (item.kind !== 'cte') {
      return item;
    }
    const body = read.read(item.body.body);
    return isNestedLevelIn(body.node, body.environment)
      ? new QueryCTENode({
          ...item.body,
          body: rewriteRead(item.body.body, read, (level, levelEnvironment) =>
            compile(level as QueryLevelNode, inner, levelEnvironment, false),
          ) as QueryCTENode['body']['body'],
        })
      : item;
  };
  return mapNodes(
    entries,
    (item) => rewriteRead(item as QueryNode, environment, entry) as QueryNode,
    null,
  ) as readonly QueryWithEntryNode[];
}

function mapSetOperationLevels(
  node: QuerySetOperationNode,
  compile: CompileNestedLevel,
  bound: ReadonlySet<string>,
  environment: NodeContext,
  rebuilt: RebuildLevelContext,
): QuerySetOperationNode {
  const { left, right, with: withClause } = node.body;
  const inner = boundWith(bound, withClause, environment);
  const arm: EnvironmentRewrite = (side, read) => {
    if (isNestedLevelIn(side, read)) {
      return compile(side as QueryLevelNode, inner, read, true);
    }
    return side.kind === 'values'
      ? side
      : mapNestedLevels(side as QueryLevelNode, compile, inner, read);
  };
  const mappedLeft = rewriteRead(left, environment, arm) as QueryQueryExpressionNode;
  const mappedRight = rewriteRead(right, environment, arm) as QueryQueryExpressionNode;
  const entries =
    withClause === undefined
      ? undefined
      : mapWithEntries(withClause.entries, compile, inner, environment);
  const changed = mappedLeft !== left || mappedRight !== right || entries !== withClause?.entries;
  if (!changed) {
    return node;
  }
  return q.uncached.setOperation({
    ...withRebuiltContext(node.body, node, environment, rebuilt),
    left: mappedLeft,
    right: mappedRight,
    ...(withClause !== undefined && entries !== undefined
      ? { with: { ...withClause, entries: [...entries] } }
      : {}),
  });
}

/**
 * Applies `compile` to the nested levels of a relation: its sides, aliased
 * relations, join sides, and the levels nested in a derived table that
 * carries no context of its own. `bound` holds the names the enclosing `WITH`
 * clauses define.
 */
export function mapRelationLevels(
  node: QueryRelationNode,
  compile: CompileNestedLevel,
  bound: ReadonlySet<string>,
  environment: NodeContext,
): QueryRelationNode {
  return relationLevels(node, { compile, bound }, environment);
}

/** The compile of nested levels and the names that the enclosing `WITH` clauses define. */
interface LevelScope {
  compile: CompileNestedLevel;
  bound: ReadonlySet<string>;
}

/**
 * `node`, read in `environment`, with its nested levels compiled; a slot or
 * an invocation reads as the node it stands for, and the rewrite keeps it in
 * place when nothing below changes (see `rewriteRead`).
 */
function relationLevels(
  node: QueryNode,
  scope: LevelScope,
  environment: NodeContext,
): QueryRelationNode {
  return rewriteRead(node, environment, (read, at) =>
    // A slot that no entered invocation declares has no levels to map.
    QuerySlotNode.is(read) ? read : (read as QueryRelationNode).visit(RELATION_LEVELS, scope, at),
  ) as QueryRelationNode;
}

/** A level that carries its own context compiles; any other level has its nested levels mapped. */
const levelRelation = (
  node: QueryLevelNode,
  { compile, bound }: LevelScope,
  environment: NodeContext,
): QueryLevelNode =>
  isNestedLevelIn(node, environment)
    ? compile(node, bound, environment, false)
    : mapNestedLevels(node, compile, bound, environment);

const RELATION_LEVELS: QueryNodeVisitor<QueryRelationNode, LevelScope, QueryRelationNode> = {
  select: levelRelation,
  set_operation: levelRelation,
  aliased_relation: (node, scope, context) => {
    const inner = node.body.relation;
    // The mapping keeps the relation kind: a level maps to a level, and a join to a join.
    const mapped = relationLevels(inner, scope, context) as QueryUnaliasedRelationNode;
    return mapped === inner
      ? node
      : new QueryAliasedRelationNode({ ...node.body, relation: mapped });
  },
  join: (node, scope, context) => {
    const mapped = mapJoinSides(node.body, (side) => relationLevels(side, scope, context));
    return mapped === node.body ? node : q.uncached.join(mapped);
  },
  identifier: (node) => node,
  table_function: (node) => node,
  syntax: (node) => node,
  values: (node) => node,
};

function mapSelectLevels(
  select: QuerySelectNode,
  compile: CompileNestedLevel,
  bound: ReadonlySet<string>,
  environment: NodeContext,
  rebuilt: RebuildLevelContext,
): QuerySelectNode {
  const { from, with: withClause } = select.body;
  const inner = boundWith(bound, withClause, environment);
  const mappedFrom =
    from === undefined ? undefined : relationLevels(from, { compile, bound: inner }, environment);
  const entries =
    withClause === undefined
      ? undefined
      : mapWithEntries(withClause.entries, compile, inner, environment);
  const changed = mappedFrom !== from || entries !== withClause?.entries;
  if (!changed) {
    return select;
  }
  return q.uncached.select({
    ...withRebuiltContext(select.body, select, environment, rebuilt),
    ...(mappedFrom !== undefined ? { from: mappedFrom } : {}),
    ...(withClause !== undefined && entries !== undefined
      ? { with: { ...withClause, entries: [...entries] } }
      : {}),
  });
}

/** The join with `relation` applied to both of its sides; the join itself when neither changes. */
export function mapJoinSides(
  join: QueryJoin,
  relation: (node: QueryRelationNode) => QueryRelationNode,
): QueryJoin {
  const sides =
    'inner' in join
      ? join.inner
      : 'left' in join
        ? join.left
        : 'right' in join
          ? join.right
          : 'full' in join
            ? join.full
            : join.cross;
  const left = relation(sides.left);
  const right = relation(sides.right);
  if (left === sides.left && right === sides.right) {
    return join;
  }
  if ('cross' in join) {
    return { cross: { left, right } };
  }
  const conditional: QueryConditionalJoin = { ...(sides as QueryConditionalJoin), left, right };
  if ('inner' in join) {
    return { inner: conditional };
  }
  if ('left' in join) {
    return { left: conditional };
  }
  if ('right' in join) {
    return { right: conditional };
  }
  return { full: conditional };
}
