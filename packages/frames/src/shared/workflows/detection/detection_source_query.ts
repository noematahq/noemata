import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import {
  type QueryExpressionNode,
  type QueryGroupByClauseNode,
  type QuerySelectListItemNode,
  type QuerySortItemNode,
  type QueryBuilder,
  type TemplateBind,
} from '@noemata/sql/query_node.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import type { QueryOrderByClause } from '@noemata/sql/structured_query.ts';
import type { ContextSlotValue } from '@noemata/sql/query_template_slot.ts';
import type { QueryLevelTag } from '../../db/query_level_context.ts';
import { StructuredRangeQueryNode } from '../../blocks/nodes/expressions/query/authored_structured_query_node.ts';
import { lowerSelectClauses } from '../../blocks/nodes/expressions/query/lower_query_expression.ts';
import { statementOf } from '../../db/instance_statement.ts';
import {
  StructuredNodeQueryNode,
  type BoundStatement,
  type NodeQueryLevel,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { selectItemName, type QueryNumberLiteralNode } from './detection_query.ts';
import type { DetectionSourceRelation } from './detection_source_node.ts';

/** A select over a detection's source; a clause bound to `undefined` is left out. */
const SOURCE_SELECT = queryTemplate(
  'statement',
  {
    source: 'relation',
    items: { list: 'select_item' },
    where: { optional: 'expression' },
    group_by: { optional: 'group_by_clause' },
    order_by: { optional: { list: 'sort' } },
    limit: { optional: 'number' },
    context: 'context',
  },
  (slots, tq) =>
    tq.select({
      items: slots.items,
      from: slots.source,
      where: slots.where,
      group_by: slots.group_by,
      order_by: slots.order_by,
      fetch: { count: slots.limit },
      context: slots.context,
    }),
);

/**
 * The clauses of a detection's source select: nodes of the definition node,
 * list nodes that extend them with the instance's projections and flags,
 * module constants, and literals of the resolved settings.
 */
export interface DetectionSourceClauses {
  readonly items: QueryListNode<QuerySelectListItemNode>;
  readonly where?: QueryExpressionNode;
  readonly group_by?: QueryGroupByClauseNode;
  readonly order_by?: readonly QuerySortItemNode[];
  readonly limit?: QueryNumberLiteralNode;
}

/** The sorts of an authored `order_by`, lowered as document syntax. */
export function authoredSorts(
  build: QueryBuilder,
  orderBy: QueryOrderByClause,
): readonly QuerySortItemNode[] {
  return lowerSelectClauses(StructuredRangeQueryNode, { order_by: orderBy }, build).order_by ?? [];
}

/**
 * The columns a source select returns, in order: the names of its items.
 * Read by an alerting detection, whose items all name their column; an
 * extract may select a star.
 */
export function sourceColumns(items: QueryListNode<QuerySelectListItemNode>): string[] {
  return items.elements.map(selectItemName);
}

/** The arguments of a detection's source select: the source relation and the clauses. */
export interface DetectionSourceArguments extends DetectionSourceClauses {
  readonly relation: DetectionSourceRelation;
}

/** Passes each clause of `clauses` to `mark`. */
export function markDetectionSourceClauses(
  {
    items,
    where,
    group_by: groupBy,
    order_by: orderBy,
    limit,
  }: MarkedFields<
    DetectionSourceClauses,
    { items: 'mark'; where: 'mark'; group_by: 'mark'; order_by: 'mark'; limit: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.node(items);
  if (where !== undefined) {
    mark.node(where);
  }
  if (groupBy !== undefined) {
    mark.node(groupBy);
  }
  if (orderBy !== undefined) {
    for (const sort of orderBy) {
      mark.node(sort);
    }
  }
  if (limit !== undefined) {
    mark.node(limit);
  }
}

/**
 * Binds {@link SOURCE_SELECT} to `args` with `bind`, using the evaluation
 * context first and the source sub-query contexts after it.
 */
function sourceSelect(
  bind: TemplateBind,
  [context, ...nested]: readonly ContextSlotValue[],
  args: DetectionSourceArguments,
) {
  return bind(SOURCE_SELECT, {
    source: args.relation.relation(nested),
    items: args.items,
    where: args.where,
    group_by: args.group_by,
    order_by: args.order_by,
    limit: args.limit,
    context,
  });
}

/** The tag of a source select's evaluation level. */
export type DetectionSourceTag = Extract<QueryLevelTag, 'query' | 'timeseries_query'>;

/** The statement of a run of a bound source select: the run's argument. */
function boundSourceStatement(
  _contexts: readonly ContextSlotValue[],
  statement: BoundStatement,
): BoundStatement {
  return statement;
}

/**
 * The node query of a source select over a relation without levels whose
 * run passes the statement, by the evaluation level's tag. The statement is
 * bound with the node's render contexts, which every run binds.
 */
const BOUND_SOURCE_QUERIES: Readonly<
  Record<DetectionSourceTag, StructuredNodeQueryNode<BoundStatement>>
> = {
  query: new StructuredNodeQueryNode({
    levels: [{ tag: 'query', options: {}, parent: null }],
    statement: boundSourceStatement,
  }),
  timeseries_query: new StructuredNodeQueryNode({
    levels: [{ tag: 'timeseries_query', options: {}, parent: null }],
    statement: boundSourceStatement,
  }),
};

/** A source-select run and the bound statement that is its argument. */
export interface DetectionSourceStatementRun {
  readonly run: NodeQueryRun<BoundStatement>;
  /**
   * The source select bound once with the run's render contexts. Kept instance
   * nodes use an `InstanceStatement`; other nodes use the invocation.
   */
  readonly statement: BoundStatement;
}

/**
 * Returns a source-select run whose argument is the select bound once with
 * the render contexts of its node query, so every run passes the same
 * statement, which `build`, the builders of the detection's workflow, bind.
 * A kept instance node binds an `InstanceStatement`, which can
 * reuse its prepared form across runs; another node binds the invocation. A
 * table or expression source runs the module-level node query of `tag`; a
 * sub-query source builds a node query with the levels of its dialect
 * lowering.
 */
export function detectionSourceStatementRun(
  build: QueryBuilder,
  args: DetectionSourceArguments,
  tag: DetectionSourceTag,
  kept: boolean,
): DetectionSourceStatementRun {
  const { relation } = args;
  const query =
    relation.levels.length === 0
      ? BOUND_SOURCE_QUERIES[tag]
      : new StructuredNodeQueryNode<BoundStatement>({
          levels: sourceLevels(relation, tag),
          statement: boundSourceStatement,
        });
  const statement = statementOf(sourceSelect(build.bind, query.renderContexts, args), kept);
  return { run: { query, tables: relation.tables, arguments: statement }, statement };
}

/** Returns the evaluation level followed by the levels of `relation`. */
function sourceLevels(
  relation: DetectionSourceRelation,
  tag: DetectionSourceTag,
): readonly NodeQueryLevel[] {
  return [
    { tag, options: {}, parent: null },
    ...relation.levels.map((level): NodeQueryLevel => ({
      ...level,
      parent: level.parent === null ? 0 : level.parent + 1,
    })),
  ];
}
