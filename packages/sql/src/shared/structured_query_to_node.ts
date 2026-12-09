import { NodeRead } from './node_read.ts';
import type { QueryValueExpression } from './query_fragment.ts';
import { isQueryFragment } from './query_fragment.ts';
import type {
  QueryBuilder,
  QueryCaseBranch,
  QueryExpressionNode,
  QueryGroupingElementNode,
  QueryJoinCondition,
  QueryJoinNode,
  QueryLevelNode,
  QueryQueryExpressionNode,
  QueryRelationNode,
  QuerySelectItemNode,
  QuerySelectNode,
  QuerySortNode,
  QueryTableNode,
  QueryUnaliasedRelationNode,
  QueryWithClause,
} from './query_node.ts';
import { isQueryExpressionNode, q } from './query_node.ts';
import { SELECT_STAR } from './query_literals.ts';
import { orderByAllSort } from './order_by_all.ts';
import type {
  AnyDynamicQueryJoinTarget,
  DynamicQueryGroupByClause,
  DynamicQueryGroupByItem,
  DynamicQueryJoinTarget,
  DynamicQueryOrderByClause,
  DynamicQuerySelectItem,
  DynamicQuerySelectValue,
  DynamicStructuredQuery,
  DynamicStructuredSelect,
  DynamicStructuredUnion,
  QueryGroupingSetsClause,
  QueryJoinTag,
  QueryLimitClause,
  QueryTableExpression,
  QueryTableFunctionArgument,
  QueryWindowSpec,
} from './structured_query.ts';
import {
  isQueryAliasMap,
  isQueryGroupingLabel,
  isQueryGroupingSetsClause,
  isQueryTableFunction,
  isStructuredUnion,
  queryGroupingSetsEntries,
  structuredQueryJoins,
} from './structured_query.ts';
import { isValueExpressionEqual } from './is_fragment_equal.ts';
import { QueryNodeKeyError } from './query_node_key_error.ts';
import { isolatedSetOperationArm } from './set_operation_arm.ts';

/** Structured query type whose relation and value positions can contain query nodes. */
export type NodeStructuredQuery = DynamicStructuredQuery<
  QueryTableNode,
  never,
  QueryExpressionNode
>;

/** The select level of {@link NodeStructuredQuery}. */
export type NodeStructuredSelect = DynamicStructuredSelect<
  QueryTableNode,
  never,
  QueryExpressionNode
>;

/** The union level of {@link NodeStructuredQuery}. */
export type NodeStructuredUnion = DynamicStructuredUnion<
  QueryTableNode,
  never,
  QueryExpressionNode
>;

/**
 * The constructors a conversion builds its nodes with: the cached builders
 * of the owner's table for an authored query, whose text and names the
 * documents bound, and `q.uncached` for a query that can hold run values.
 */
type NodeBuilders = QueryBuilder;

/** Returns a query node for a pre-built node or authored value expression. */
function valueNode(
  value: QueryValueExpression | QueryExpressionNode,
  build: NodeBuilders,
): QueryExpressionNode {
  return isQueryExpressionNode(value) ? value : build.valueExpression(value);
}

/** Converts one structured SELECT item to query nodes. */
export function selectItemNodes(
  item: DynamicQuerySelectItem<never, QueryExpressionNode>,
): QuerySelectItemNode[] {
  return selectItems(item, q.uncached);
}

/**
 * {@link selectItemNodes} with `build`, for an item whose values a
 * document and its settings fix, such as the items of a detection's emit.
 */
export function fixedSelectItemNodes(
  item: DynamicQuerySelectItem<never, QueryExpressionNode>,
  build: QueryBuilder,
): QuerySelectItemNode[] {
  return selectItems(item, build);
}

function selectItems(
  item: DynamicQuerySelectItem<never, QueryExpressionNode>,
  build: NodeBuilders,
): QuerySelectItemNode[] {
  if (item === '*') {
    return [SELECT_STAR];
  }
  if (isQueryAliasMap(item)) {
    const pairs = Object.entries(item.as).map(([alias, value]) =>
      build.aliasedSelectItem(
        build.selectItem(selectValueNode(value, build)),
        build.unqualifiedIdentifier(alias),
      ),
    );
    if (pairs.length === 0) {
      throw new Error(
        `Invalid select item: \`as\` must name at least one output column, got ${JSON.stringify(item)}.`,
      );
    }
    return pairs;
  }
  if (isQueryGroupingLabel(item)) {
    // `substituteGroupingLabel` replaces every placeholder before an item
    // reaches here. If one survived, the caller forgot to run the pass.
    throw new Error(
      'Internal invariant: `{ grouping: {} }` placeholder reached `selectItemNodes` unsubstituted.',
    );
  }
  return [build.selectItem(valueNode(item, build))];
}

/** Converts an aliased SELECT value, including windowed tuples, to a query node. */
function selectValueNode(
  value: DynamicQuerySelectValue<never, QueryExpressionNode>,
  build: NodeBuilders,
): QueryExpressionNode {
  if (Array.isArray(value)) {
    return windowNode(value[0], value[1].over, build);
  }
  if (isQueryGroupingLabel(value)) {
    // `substituteGroupingLabel` runs before `selectItemNodes`, so any label
    // in an alias map has already been replaced. A leaked placeholder means
    // the pass was skipped.
    throw new Error(
      'Internal invariant: `{ grouping: {} }` placeholder reached `selectValueNode` unsubstituted.',
    );
  }
  return valueNode(value, build);
}

/** Converts a windowed SELECT value to a query node. */
function windowNode(
  expression: QueryValueExpression,
  spec: QueryWindowSpec,
  build: NodeBuilders,
): QueryExpressionNode {
  const partition =
    spec.partition_by === undefined
      ? undefined
      : (Array.isArray(spec.partition_by) ? spec.partition_by : [spec.partition_by]).map((expr) =>
          build.valueExpression(expr),
        );
  return build.window({
    expression: build.valueExpression(expression),
    ...(partition !== undefined ? { partition_by: partition } : {}),
    ...(spec.order_by !== undefined ? { order_by: sorts(spec.order_by, build) } : {}),
  });
}

/** Converts a `FROM` value to a relation node. */
function relationNode(
  from: QueryTableExpression | QueryTableNode,
  build: NodeBuilders,
): QueryUnaliasedRelationNode {
  if (isQueryFragment(from)) {
    // Authored relation text, or the name of a binding.
    return build.syntax.relation(from);
  }
  if (isQueryTableFunction(from)) {
    const { name, arguments: args } = from.table_function;
    return build.tableFunction(
      name,
      args.map((argument) => tableFunctionArgument(argument, build)),
    );
  }
  if (from === null || typeof from !== 'object') {
    throw new Error(
      `Invalid \`from\`: expected a QueryFragment or QueryTableNode, got ${from === null ? 'null' : typeof from}.`,
    );
  }
  if (
    from.kind === 'invocation' ||
    from.kind === 'identifier' ||
    from.kind === 'syntax' ||
    from.kind === 'select' ||
    from.kind === 'set_operation' ||
    from.kind === 'values'
  ) {
    return from;
  }
  throw new Error(
    'Invalid `from`: object is neither a QueryFragment nor a relation QueryTableNode ' +
      '(a bare `param`/`macro`, or an ambiguous `{ sql, from }`, is not a valid table position).',
  );
}

/**
 * An argument of a `{ table_function }` call as an expression node. A nested
 * call is a function call node; the dialect's table argument rule reads it as
 * the table function it calls.
 */
function tableFunctionArgument(
  argument: QueryTableFunctionArgument,
  build: NodeBuilders,
): QueryExpressionNode {
  if (isQueryTableFunction(argument)) {
    const { name, arguments: args } = argument.table_function;
    return build.call(
      name,
      args.map((nested) => tableFunctionArgument(nested, build)),
    );
  }
  return build.valueExpression(argument);
}

/** A relation with its optional `AS <alias>`. */
function aliasedRelationNode(
  from: QueryTableExpression | QueryTableNode,
  alias: string | undefined,
  build: NodeBuilders,
): QueryRelationNode {
  const relation = relationNode(from, build);
  return alias === undefined
    ? relation
    : build.aliasedRelation(relation, build.unqualifiedIdentifier(alias));
}

const JOIN_KINDS: Record<QueryJoinTag, 'inner' | 'left' | 'right' | 'full' | 'cross'> = {
  inner_join: 'inner',
  left_join: 'left',
  right_join: 'right',
  full_join: 'full',
  cross_join: 'cross',
};

/**
 * Builds one join node over `left`, the relation built so far. A `cross_join`
 * takes no condition; every other kind requires exactly one of `on` or `using`.
 */
function joinNode(
  left: QueryRelationNode,
  tag: QueryJoinTag,
  target: AnyDynamicQueryJoinTarget<QueryTableNode, QueryExpressionNode>,
  build: NodeBuilders,
): QueryJoinNode {
  const right = aliasedRelationNode(target.from, target.as, build);
  const kind = JOIN_KINDS[tag];
  if (kind === 'cross') {
    return build.join({ cross: { left, right } });
  }
  const conditional = target as DynamicQueryJoinTarget<QueryTableNode, QueryExpressionNode>;
  const usingColumns =
    conditional.using === undefined
      ? []
      : Array.isArray(conditional.using)
        ? conditional.using
        : [conditional.using];
  if (conditional.on !== undefined && usingColumns.length > 0) {
    throw new Error('A join cannot specify both `on` and `using`.');
  }
  let condition: QueryJoinCondition;
  if (conditional.on !== undefined) {
    condition = { on: valueNode(conditional.on, build) };
  } else if (usingColumns.length > 0) {
    condition = { using: { columns: usingColumns } };
  } else {
    throw new Error(`A ${kind.toUpperCase()} JOIN requires an \`on\` or \`using\` condition.`);
  }
  return build.join({ [kind]: { left, right, condition } } as QueryJoinNode['body']);
}

/** Converts an `order_by` clause to sort nodes. */
export function sortNodes(
  orderBy: DynamicQueryOrderByClause<QueryExpressionNode>,
): QuerySortNode[] {
  return sorts(orderBy, q.uncached);
}

/** {@link sortNodes} with `build`, for an `order_by` that a document and its settings fix. */
export function fixedSortNodes(
  orderBy: DynamicQueryOrderByClause<QueryExpressionNode>,
  build: QueryBuilder,
): QuerySortNode[] {
  return sorts(orderBy, build);
}

function sorts(
  orderBy: DynamicQueryOrderByClause<QueryExpressionNode>,
  build: NodeBuilders,
): QuerySortNode[] {
  if (Array.isArray(orderBy)) {
    const [expression, direction] = orderBy;
    return [
      build.sort(valueNode(expression, build), {
        direction: 'desc' in direction ? { desc: {} } : { asc: {} },
      }),
    ];
  }
  if (typeof orderBy === 'object' && orderBy !== null) {
    if ('all' in orderBy) {
      return [orderByAllSort()];
    }
    if ('by' in orderBy) {
      const entries = Object.entries(orderBy.by);
      if (entries.length === 0) {
        throw new Error('Invalid `order_by`: `by` must name at least one column.');
      }
      return entries.map(([column, direction]) =>
        build.sort(build.ident(column), {
          direction: String(direction).toUpperCase() === 'DESC' ? { desc: {} } : { asc: {} },
        }),
      );
    }
  }
  return [build.sort(valueNode(orderBy, build))];
}

/** Converts a `limit` clause to row-limiting query nodes. */
function limitClauses(
  clause: QueryLimitClause,
  build: NodeBuilders,
): Pick<QuerySelectNode['body'], 'fetch' | 'offset'> {
  if (isQueryFragment(clause)) {
    return { fetch: { count: build.syntax.expression(clause) } };
  }
  if (typeof clause === 'number') {
    return { fetch: { count: clause } };
  }
  const [limit, offset] = Array.isArray(clause) ? clause : [clause.limit, clause.offset];
  return { fetch: { count: limit }, ...(offset !== undefined ? { offset } : {}) };
}

/** Converts a `WITH` clause to query nodes, or returns `undefined` when it is empty. */
function withClause(
  withClause: NonNullable<NodeStructuredQuery['with']>,
  build: NodeBuilders,
): QueryWithClause | undefined {
  const entries = Object.entries(withClause);
  if (entries.length === 0) {
    return undefined;
  }
  return {
    entries: entries.map(([name, entry]) => {
      if ('cse' in entry) {
        return build.cse(build.unqualifiedIdentifier(name), valueNode(entry.cse, build));
      }
      if (!('cte' in entry)) {
        throw new Error(
          `Invalid \`with\` entry "${name}": expected \`{ cte: ... }\` or \`{ cse: ... }\`.`,
        );
      }
      const body = isQueryFragment(entry.cte) ? build.syntax.statement(entry.cte) : entry.cte;
      return build.cte(build.unqualifiedIdentifier(name), body, {
        materialized: entry.materialized,
      });
    }),
  };
}

/**
 * Converts a structured query level to a level node, leaving SQL rendering to
 * the dialect: a select level to a select node, a union level to a
 * set-operation node.
 */
export function structuredQueryToNode(query: NodeStructuredSelect): QuerySelectNode;
export function structuredQueryToNode(query: NodeStructuredQuery): QueryLevelNode;
export function structuredQueryToNode(query: NodeStructuredQuery): QueryLevelNode {
  return levelNode(query, q.uncached);
}

/**
 * Converts an authored structured query level with `build`, the builders of
 * the table of the query's owner. With the cached builders, nodes built over
 * authored text and names are shared by exact key, and nodes over uncached
 * nodes remain uncached. The query must contain no run values.
 */
export function authoredStructuredQueryToNode(
  query: NodeStructuredSelect,
  build: QueryBuilder,
): QuerySelectNode;
export function authoredStructuredQueryToNode(
  query: NodeStructuredQuery,
  build: QueryBuilder,
): QueryLevelNode;
export function authoredStructuredQueryToNode(
  query: NodeStructuredQuery,
  build: QueryBuilder,
): QueryLevelNode {
  return levelNode(query, build);
}

function levelNode(query: NodeStructuredQuery, build: NodeBuilders): QueryLevelNode {
  return isStructuredUnion(query) ? unionToNode(query, build) : selectToNode(query, build);
}

/**
 * Converts a union level to a left-nested chain of `UNION ALL` set-operation
 * nodes. A `with`, `order_by`, or `limit` on the level applies to the combined
 * rows, so the chain is then the relation of a `SELECT *` carrying those
 * clauses; without them the chain is the level itself.
 */
function unionToNode(query: NodeStructuredUnion, build: NodeBuilders): QueryLevelNode {
  if (query.union_all.length < 2) {
    throw new Error(
      `StructuredQuery: \`union_all\` needs at least two arms, but found ${query.union_all.length}.`,
    );
  }
  const [first, ...rest] = query.union_all.map((arm) => armNode(arm, build));
  const chain = rest.reduce<QueryQueryExpressionNode>(
    (left, right) =>
      build.setOperation({ left, operator: { union: {} }, quantifier: { all: {} }, right }),
    first!,
  );
  const entries = query.with === undefined ? undefined : withClause(query.with, build);
  if (entries === undefined && query.order_by === undefined && query.limit === undefined) {
    return chain as QueryLevelNode;
  }
  const select: QuerySelectNode['body'] = { items: [SELECT_STAR], from: chain };
  if (entries !== undefined) {
    select.with = entries;
  }
  if (query.order_by !== undefined) {
    select.order_by = sorts(query.order_by, build);
  }
  if (query.limit !== undefined) {
    Object.assign(select, limitClauses(query.limit, build));
  }
  return build.select(select);
}

/**
 * An arm as the query expression it contributes: a nested query as itself, with
 * a `WITH` it carries scoped to it (see {@link isolatedSetOperationArm}); a
 * table expression or table node as `SELECT * FROM <arm>`.
 */
function armNode(
  arm: QueryTableExpression | QueryTableNode,
  build: NodeBuilders,
): QueryQueryExpressionNode {
  const relation = relationNode(arm, build);
  const { kind } = NodeRead.of(relation);
  if (kind === 'select' || kind === 'set_operation' || kind === 'values') {
    // An invocation of a query stands for it in an arm position.
    return isolatedSetOperationArm(relation as QueryQueryExpressionNode);
  }
  return build.select({ items: [SELECT_STAR], from: relation });
}

/** Converts a select level to a select node. */
function selectToNode(query: NodeStructuredSelect, build: NodeBuilders): QuerySelectNode {
  if (query.from === undefined) {
    throw new Error('StructuredQuery: `from` is required.');
  }

  const joins = structuredQueryJoins(query);
  const tags = new Set(joins.map((join) => join.tag));
  if (tags.size > 1) {
    throw new Error(
      `StructuredQuery: at most one join key is allowed, but found ${[...tags].join(', ')}.`,
    );
  }

  // The label node is built lazily: nothing pays for the CASE tree (or its
  // duplicate-set validation) on a grouping-sets query whose select never
  // projects the placeholder. `getGroupingLabelNode` throws on the first read
  // when the placeholder appears without a grouping-sets clause; that keeps
  // the check as close as possible to the offending select item.
  let groupingLabelCache: QueryExpressionNode | undefined;
  const getGroupingLabelNode = (): QueryExpressionNode => {
    if (groupingLabelCache !== undefined) {
      return groupingLabelCache;
    }
    if (!isQueryGroupingSetsClause(query.group_by)) {
      throw new Error(
        '`{ grouping: {} }` in a SELECT is only valid on a query with `group_by: { grouping_sets: … }`.',
      );
    }
    groupingLabelCache = groupingLabelNode(query.group_by, build);
    return groupingLabelCache;
  };

  const items: QuerySelectItemNode[] = [];
  if (query.select !== undefined) {
    for (const item of Array.isArray(query.select) ? query.select : [query.select]) {
      items.push(...selectItems(substituteGroupingLabel(item, getGroupingLabelNode), build));
    }
  }

  // Each join takes the relation built so far as its left side.
  const from = joins.reduce<QueryRelationNode>(
    (left, join) => joinNode(left, join.tag, join.target, build),
    aliasedRelationNode(query.from, query.as, build),
  );

  const select: QuerySelectNode['body'] = {
    items: items.length === 0 ? [SELECT_STAR] : items,
    from,
  };

  if (query.with !== undefined) {
    const entries = withClause(query.with, build);
    if (entries !== undefined) {
      select.with = entries;
    }
  }
  if (query.where !== undefined) {
    select.where = valueNode(query.where, build);
  }
  if (query.group_by !== undefined) {
    select.group_by = build.groupBy(groupingElements(query.group_by, build));
  }
  if (query.order_by !== undefined) {
    select.order_by = sorts(query.order_by, build);
  }
  if (query.limit !== undefined) {
    Object.assign(select, limitClauses(query.limit, build));
  }

  return build.select(select);
}

/**
 * Rebuild a select item with any {@link QueryGroupingLabel} placeholder
 * replaced by the synthesized label node. The placeholder is recognised as a
 * bare item and as an `as`-map value; a windowed tuple whose expression is the
 * placeholder is rejected — `LABEL OVER (…)` has no meaning. The label node is
 * built on first sight (lazy), so a select with no placeholder pays nothing.
 */
function substituteGroupingLabel(
  item: DynamicQuerySelectItem<never, QueryExpressionNode>,
  getLabel: () => QueryExpressionNode,
): DynamicQuerySelectItem<never, QueryExpressionNode> {
  if (isQueryGroupingLabel(item)) {
    return getLabel();
  }
  if (isQueryAliasMap(item)) {
    let changed = false;
    const rebuilt: Record<string, DynamicQuerySelectValue<never, QueryExpressionNode>> = {};
    for (const [alias, value] of Object.entries(item.as)) {
      const replaced = substituteLabelInSelectValue(value, getLabel);
      if (replaced !== value) {
        changed = true;
      }
      rebuilt[alias] = replaced;
    }
    return changed ? { as: rebuilt } : item;
  }
  return item;
}

/**
 * The placeholder replacement for one alias-map or windowed-tuple value: the
 * label node in place of the placeholder, an error when the placeholder is
 * wrapped in a window (grouping-set labels are per-row constants and cannot
 * carry an `OVER (…)`), otherwise the value unchanged.
 */
function substituteLabelInSelectValue(
  value: DynamicQuerySelectValue<never, QueryExpressionNode>,
  getLabel: () => QueryExpressionNode,
): DynamicQuerySelectValue<never, QueryExpressionNode> {
  if (isQueryGroupingLabel(value)) {
    return getLabel();
  }
  if (Array.isArray(value)) {
    const [expression, modifier] = value;
    if (isQueryGroupingLabel(expression)) {
      throw new Error('A grouping-set label cannot carry an `OVER (…)` window.');
    }
    return [expression, modifier];
  }
  return value;
}

/** The `group_by` clause as grouping-element nodes. */
export function groupByNodes(
  clause: DynamicQueryGroupByClause<never, QueryExpressionNode>,
): QueryGroupingElementNode[] {
  return groupingElements(clause, q.uncached);
}

function groupingElements(
  clause: DynamicQueryGroupByClause<never, QueryExpressionNode>,
  build: NodeBuilders,
): QueryGroupingElementNode[] {
  if (isQueryGroupingSetsClause<DynamicQueryGroupByItem<never, QueryExpressionNode>>(clause)) {
    const entries = queryGroupingSetsEntries(clause);
    const sets = entries.map(([, dims]) => dims.map((dim) => valueNode(dim, build)));
    return [build.groupingSets(sets)];
  }
  const items = Array.isArray(clause) ? clause : [clause];
  return items.map((dim) => valueNode(dim, build));
}

/**
 * The node that a {@link QueryGroupingLabel} placeholder on a grouping-sets
 * query resolves to: a searched CASE over `GROUPING(<union of dimensions>)`
 * whose branches map each set's bitmask to its label (map key or positional
 * index as a string).
 *
 * The union of dimensions is taken in first-mentioned order so the bitmask
 * layout is stable across compiles. Equal dimensions, as text or as nodes,
 * dedupe by {@link isGroupByDimensionEqual}.
 * Two sets with the same bitmask (i.e., the same dimensions) are rejected as
 * an author error — their rows share a label at result time, so no branch
 * distinguishes them.
 *
 * A single set that references no dimensions (the degenerate `{ total: [] }` /
 * `[[]]` shape) yields a constant string label instead of a CASE, since
 * ClickHouse's `GROUPING(...)` requires at least one argument.
 */
function groupingLabelNode(
  clause: QueryGroupingSetsClause<DynamicQueryGroupByItem<never, QueryExpressionNode>>,
  build: NodeBuilders,
): QueryExpressionNode {
  const entries = queryGroupingSetsEntries(clause);
  if (entries.length === 0) {
    throw new Error('`grouping_sets` must contain at least one set.');
  }
  const { union, setIndices } = groupingSetsDimensionUnion(entries);
  const arity = union.length;
  const seenMasks = new Map<number, string>();
  const branches: QueryCaseBranch[] = [];
  for (let s = 0; s < entries.length; s++) {
    const [key] = entries[s];
    const present = new Set(setIndices[s]);
    let mask = 0;
    for (let i = 0; i < arity; i++) {
      if (!present.has(i)) {
        // Bitmask reads left to right, so the first argument occupies the
        // highest bit — `GROUPING(a, b)` with `b` aggregated yields `01`.
        mask |= 1 << (arity - 1 - i);
      }
    }
    const collision = seenMasks.get(mask);
    if (collision !== undefined) {
      throw new Error(
        `\`grouping_sets\` sets \`${collision}\` and \`${key}\` have the same dimensions; each set must be distinct so its rows can be told apart.`,
      );
    }
    seenMasks.set(mask, key);
    branches.push({ when: build.number(mask), then: build.string(key) });
  }
  if (arity === 0) {
    // Every set references no dimensions — a degenerate grouping-sets query
    // that only spells the grand total. The duplicate-set check above has
    // already rejected two-empty-sets, so exactly one entry survives here.
    return build.string(entries[0][0]);
  }
  return build.case({
    operand: build.call(
      'GROUPING',
      union.map((dim) => valueNode(dim, build)),
    ),
    branches,
  });
}

/**
 * The union of dimensions across all sets, in first-mentioned order, paired
 * with each set's index list into that union. Equal dimensions, as text or
 * as nodes, dedupe by {@link isGroupByDimensionEqual}.
 */
export function groupingSetsDimensionUnion<TNode extends QueryExpressionNode>(
  entries: ReadonlyArray<[string, ReadonlyArray<QueryValueExpression | TNode>]>,
): {
  union: Array<QueryValueExpression | TNode>;
  setIndices: number[][];
} {
  const union: Array<QueryValueExpression | TNode> = [];
  const indexOf = (dim: QueryValueExpression | TNode): number => {
    for (let i = 0; i < union.length; i++) {
      if (isGroupByDimensionEqual<TNode>(union[i], dim)) {
        return i;
      }
    }
    return -1;
  };
  const setIndices = entries.map(([, dims]) =>
    dims.map((dim) => {
      const at = indexOf(dim);
      if (at >= 0) {
        return at;
      }
      union.push(dim);
      return union.length - 1;
    }),
  );
  return { union, setIndices };
}

/**
 * Equality on a group-by dimension: text-equal fragments and identifier
 * objects compare structurally via {@link isValueExpressionEqual}. When
 * either side is a {@link QueryExpressionNode}, the other side's authored
 * value is built as the node `q.uncached.valueExpression` returns, and the
 * two compare by exact key, so a dimension node built from `ServiceName`
 * equals the text `ServiceName`. A node without an exact key, such as one
 * that holds a template slot, equals only itself. Shared by the
 * grouping-sets union walk and by the flat-form dedup in
 * `prependMissingGroupByDimensions`.
 */
export function isGroupByDimensionEqual<TNode extends QueryExpressionNode>(
  a: QueryValueExpression | TNode,
  b: QueryValueExpression | TNode,
): boolean {
  if (a === b) {
    return true;
  }
  if (isQueryExpressionNode(a) || isQueryExpressionNode(b)) {
    const left = dimensionKey(a);
    return left !== null && left === dimensionKey(b);
  }
  return isValueExpressionEqual(a, b);
}

/** The exact key of a dimension as a node, or `null` for a node without one. */
function dimensionKey(dimension: QueryValueExpression | QueryExpressionNode): string | null {
  const node = isQueryExpressionNode(dimension) ? dimension : q.uncached.valueExpression(dimension);
  try {
    return node.exactKey;
  } catch (error) {
    if (QueryNodeKeyError.is(error)) {
      return null;
    }
    throw error;
  }
}
