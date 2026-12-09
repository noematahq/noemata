import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import {
  isQueryExpressionNode,
  q,
  type QueryQueryExpressionNode,
  type QuerySelectListItemNode,
  type QuerySortNode,
  type QueryBuilder,
  type TemplateBind,
} from '@noemata/sql/query_node.ts';
import { queryTemplate, type TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type {
  SlotValue,
  TemplateInput,
  TemplateSlots,
  TemplateValues,
} from '@noemata/sql/query_template_slot.ts';
import {
  fixedSelectItemNodes,
  fixedSortNodes,
  selectItemNodes,
  sortNodes,
} from '@noemata/sql/structured_query_to_node.ts';
import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';
import {
  boundStatementQuery,
  NODE_QUERY_SOURCE_RELATION,
  singleLevelQuery,
  type BoundStatement,
  type StructuredNodeQueryNode,
} from '../blocks/nodes/expressions/query/node_query.ts';
import { markStatement, statementOf } from '../db/instance_statement.ts';
import { planEmit, type EmitChildPlan, type EmitPlan } from './emit_plan.ts';

/** The slots of an emit projection: the root level's context, the projected items, and the clauses the emit authored. */
const EMIT_SLOTS = {
  context: 'context',
  items: { list: 'select_item' },
  where: { optional: 'expression' },
  order_by: { optional: { list: 'sort' } },
  limit: { optional: 'number' },
} as const;

/** The slot of the emit source's items: the source table's columns, then the detection columns. */
const SOURCE_SLOTS = { source: { list: 'select_item' } } as const;

/** The projection's clauses besides the root level's context. */
export type EmitClauses = Omit<TemplateValues<typeof EMIT_SLOTS>, 'context'>;

/** `*`, the items of an emit that projects no value. */
const STAR_ITEMS = q.cached.nodeList([SELECT_STAR]);

/**
 * The select items of an emit source: `*` or the source table's columns,
 * then the detection columns.
 */
export type EmitSourceItems = QueryListNode<QuerySelectListItemNode>;

/** The projection's select over `from`; a clause bound to `undefined` is left out. */
function projection(
  slots: TemplateSlots<typeof EMIT_SLOTS>,
  from: TemplateInput<SlotValue<'relation'>>,
  tq: TemplateQueryFactories,
): TemplateInput<SlotValue<'statement'>> {
  return tq.select({
    items: slots.items,
    from,
    where: slots.where,
    order_by: slots.order_by,
    fetch: { count: slots.limit },
    context: slots.context,
  });
}

/** The projection over the emit's input. */
const EMIT_PROJECTION = queryTemplate('statement', EMIT_SLOTS, (slots, tq) =>
  projection(slots, NODE_QUERY_SOURCE_RELATION, tq),
);

/** The projection over the emit source. */
const EMIT_PROJECTION_OVER_SOURCE = queryTemplate(
  'statement',
  { ...EMIT_SLOTS, ...SOURCE_SLOTS },
  (slots, tq) =>
    projection(
      slots,
      tq.select({ items: slots.source, from: NODE_QUERY_SOURCE_RELATION, context: slots.context }),
      tq,
    ),
);

/** The emit source's statement over the input. */
const EMIT_SOURCE = queryTemplate(
  'statement',
  { ...SOURCE_SLOTS, context: 'context' },
  ({ source, context }, tq) =>
    tq.select({ items: source, from: NODE_QUERY_SOURCE_RELATION, context }),
);

/**
 * The emit source over the input as a node query, which every run shares. A
 * run binds the input under `NODE_QUERY_SOURCE` and passes the source items
 * of the input's columns as its arguments.
 */
export const EMIT_SOURCE_QUERY = singleLevelQuery<EmitSourceItems>((context, source) =>
  EMIT_SOURCE.bind({ source, context }),
);

/** The projection over the emit's input, whose runs pass the statement over the emit's clauses. */
const EMIT_PROJECTION_QUERY = boundStatementQuery();

/** The projection over the emit source, whose runs pass the statement over the clauses and source items. */
const EMIT_PROJECTION_OVER_SOURCE_QUERY = boundStatementQuery();

/**
 * An `@expr/emit` projection planned before the emit runs: a run of the
 * shared projection query over the emit's input, which binds the emit's
 * clauses, and the record plan of each child. A run binds the emit's input
 * under `NODE_QUERY_SOURCE`.
 */
export interface PreparedEmit {
  readonly query: StructuredNodeQueryNode<BoundStatement>;
  /** The projection's statement over the emit's clauses, which every run of the emit passes. */
  readonly arguments: QueryQueryExpressionNode;
  /** Immutable child instructions reading the aliases the projection projects. */
  readonly children: readonly EmitChildPlan[];
}

/** The prepared form of `@expr/emit` props, which only the runtime composes. */
export interface PreparedEmitProps {
  prepared: PreparedEmit;
}

/**
 * Plans `props` (see {@link planEmit}) and lowers the projection's clauses
 * into the arguments of a statement template: the items, or `*` when the
 * plan projects none, the row filter, and the ordering. The projection has
 * no `group_by`, so the clauses lower as the clauses of an `@expr/query`
 * level without one. The props are the evaluated props of one `@expr/emit`
 * instance, which no store's builders own, so the statement is uncached.
 */
export function prepareEmit(props: ComposedEmitProps): PreparedEmit {
  const plan = planEmit(props);
  return {
    query: EMIT_PROJECTION_QUERY,
    arguments: EMIT_PROJECTION.bind({
      ...uncachedClauses(plan),
      context: EMIT_PROJECTION_QUERY.renderContexts[0],
    }),
    children: plan.children,
  };
}

/**
 * An emit projection over the emit source of one table: a run of the shared
 * projection query over the emit source, which binds the emit's clauses and
 * source items, and the record plan of each child. A run binds the emit's
 * input under `NODE_QUERY_SOURCE`.
 */
export interface SourcedEmit {
  readonly query: StructuredNodeQueryNode<BoundStatement>;
  /** The projection's statement over the clauses and source items, which every run of the emit passes. */
  readonly arguments: BoundStatement;
  /** Immutable child instructions reading the aliases the projection projects. */
  readonly children: readonly EmitChildPlan[];
}

/**
 * Passes the query and the statement of `emit` to `mark`. The child plans
 * name projected aliases and hold literals.
 */
export function markSourcedEmit(
  {
    query,
    arguments: statement,
  }: MarkedFields<SourcedEmit, { query: 'mark'; arguments: 'mark'; children: 'skip' }>,
  mark: InternedMark,
): void {
  mark.node(query);
  markStatement(statement, mark);
}

/**
 * {@link prepareEmit} over the emit source `source` with the nodes of
 * `build`, for props that a detection's document, its settings, the columns
 * it reads, and its host route fix. A detection instance builds it when it
 * is constructed, and binds the statement with `build`, so instances with
 * equal clauses and source items share it. With `kept`, the detect step keeps the instance
 * node across runs, and the statement is an instance statement.
 */
export function fixedSourcedEmit(
  build: QueryBuilder,
  props: ComposedEmitProps,
  source: EmitSourceItems,
  kept: boolean,
): SourcedEmit {
  const plan = planEmit(props);
  const { where, orderBy } = plan;
  return sourcedEmit(build.bind, plan, source, kept, {
    items:
      plan.select.length === 0
        ? STAR_ITEMS
        : build.nodeList(plan.select.flatMap((item) => fixedSelectItemNodes(item, build))),
    where:
      where === undefined
        ? undefined
        : isQueryExpressionNode(where)
          ? where
          : build.valueExpression(where),
    order_by:
      orderBy === undefined
        ? undefined
        : build.nodeList<QuerySortNode>(fixedSortNodes(orderBy, build)),
    limit: plan.limit === undefined ? undefined : build.number(plan.limit),
  });
}

/**
 * {@link fixedSourcedEmit} with uncached nodes, for an emit over a table
 * whose columns come from data, such as an extract that selects `*`.
 */
export function uncachedSourcedEmit(
  props: ComposedEmitProps,
  source: EmitSourceItems,
): SourcedEmit {
  const plan = planEmit(props);
  return sourcedEmit(q.uncached.bind, plan, source, false, uncachedClauses(plan));
}

/** The projection clauses of `plan`, built with `q.uncached`. */
function uncachedClauses(plan: EmitPlan): EmitClauses {
  const { where, orderBy } = plan;
  return {
    items:
      plan.select.length === 0
        ? [SELECT_STAR]
        : plan.select.flatMap((item) => selectItemNodes(item)),
    where:
      where === undefined
        ? undefined
        : isQueryExpressionNode(where)
          ? where
          : q.uncached.valueExpression(where),
    order_by: orderBy === undefined ? undefined : sortNodes(orderBy),
    limit: plan.limit === undefined ? undefined : q.uncached.number(plan.limit),
  };
}

/**
 * The sourced emit of `plan` over `source` with the projection clauses
 * `clauses`, whose statement `bind` binds and is an instance statement when
 * `kept`.
 */
function sourcedEmit(
  bind: TemplateBind,
  plan: EmitPlan,
  source: EmitSourceItems,
  kept: boolean,
  clauses: EmitClauses,
): SourcedEmit {
  return {
    query: EMIT_PROJECTION_OVER_SOURCE_QUERY,
    arguments: statementOf(
      bind(EMIT_PROJECTION_OVER_SOURCE, {
        ...clauses,
        source,
        context: EMIT_PROJECTION_OVER_SOURCE_QUERY.renderContexts[0],
      }),
      kept,
    ),
    children: plan.children,
  };
}
