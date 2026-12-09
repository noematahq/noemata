import { tableRelation } from '@noemata/sql/compile/assembly.ts';
import { tableExpressionTextKind } from '@noemata/sql/table_expression_text.ts';
import {
  isLevelNode,
  q,
  type QueryBuilder,
  type QueryLevelNode,
  type QueryRelationNode,
  type QueryRenderContext,
  type QueryTableNode,
} from '@noemata/sql/query_node.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryTemplate, TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import type { ContextSlotValue, TemplateInput } from '@noemata/sql/query_template_slot.ts';
import {
  QUERY_JOIN_TAGS,
  isStructuredUnion,
  mapStructuredQueryFroms,
  structuredQueryFroms,
} from '@noemata/sql/structured_query.ts';
import type { QueryTableExpression } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type {
  AbsoluteTimerange,
  TimerangeTransform,
  Timezone,
} from '@noemata/std/timerange/timerange_types.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  ViewLevelBody,
  ViewLevelQuery,
  ViewLevelTag,
  ViewTaggedQuery,
} from '@noemata/frames-schema/view/view_from.ts';
import { isViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { ViewLevelFrom } from '../view/resolve/view_from.ts';
import type { ViewRelationNode } from '../view/model/view_relation_node.ts';
import { queryLevelContext } from './query_level_context.ts';
import { readBody } from './read_body.ts';
import { toRenderContext } from './render_context.ts';
import { ViewLevelParseError } from './view_level_errors.ts';

/**
 * The context of the query reading the view, which a `query` level resolves
 * against: its window before any transform, the transform itself, and the
 * selected end of a rounded window.
 */
export interface ViewRelationAmbient {
  timezone: Timezone;
  timerange: AbsoluteTimerange | undefined;
  transform: TimerangeTransform | undefined;
  selectedEnd: number | undefined;
}

/** One level of a tagged `from` and the context slot its render context binds to. */
export interface ViewFromLevel {
  slot: string;
  tag: ViewLevelTag;
  body: ViewLevelBody;
}

/** A context slot for each level, by slot name. */
export type LevelSlots = Readonly<Record<string, 'context'>>;

/** A tagged `from` lowered once, with a context slot on each level. */
export interface ViewFromTemplate {
  readonly template: QueryTemplate<LevelSlots, QueryRelationNode>;
  readonly levels: readonly ViewFromLevel[];
}

/**
 * The template of the level `table`'s CTE selects from
 * (`ViewRelationNode.fromLevel`) in the relation's dialect, or `undefined`
 * for a relation that reads its physical table.
 * `ViewRelationNode.fromTemplate` keeps it.
 */
function relationTemplateOf(table: ViewRelationNode): ViewFromTemplate | undefined {
  const relation = table.fromLevel;
  const parser = table.dialect.query;
  if (relation === undefined) {
    return undefined;
  }
  const levels = new Map<ViewTaggedQuery, ViewFromLevel>();
  collectLevels(relation, levels);
  const types: LevelSlots = Object.fromEntries(
    [...levels.values()].map(({ slot }) => [slot, 'context' as const]),
  );
  const template = q.template('relation', types, (slots, tq) =>
    relationNode(table.cached, relation, (tagged) => slots[levels.get(tagged)!.slot]!, parser, tq),
  );
  return { template, levels: [...levels.values()] };
}

/**
 * Returns the relation a view table's CTE selects from, or `undefined` for a
 * table that reads its physical table. Each level carries the render context
 * resolved from its tag. A `query` level without a `timerange` and with only
 * `from`, `as`, and a join returns the join relation directly, keeping the
 * join alias in scope for the CTE's `WHERE` and scalars. The table's levels
 * are parsed and lowered once per dialect into its relation template. Each
 * call binds the render contexts from `ambient`.
 */
export function lowerViewRelation(
  table: ViewRelationNode,
  ambient: ViewRelationAmbient,
): QueryRelationNode | undefined {
  const known = table.fromOwner.fromTemplate(relationTemplateOf);
  if (known === undefined) {
    return undefined;
  }
  const contexts: Record<string, ContextSlotValue> = {};
  for (const { slot, tag, body } of known.levels) {
    contexts[slot] = toRenderContext(levelContext(tag, body, ambient));
  }
  return known.template.bind(contexts);
}

/** The ambient of a reading query without a window. */
const NO_WINDOW: ViewRelationAmbient = {
  timezone: 'UTC',
  timerange: undefined,
  transform: undefined,
  selectedEnd: undefined,
};

/**
 * The relation of a view table under a reading query without a window, and
 * the levels of the relation that read the window of the query reading the
 * table, by the context the relation binds each of them to.
 */
export interface ViewFromRelation {
  readonly relation: QueryRelationNode;
  readonly windowLevels: ReadonlyMap<QueryRenderContext, ViewFromLevel>;
}

/**
 * The {@link ViewFromRelation} of `table`, or `undefined` for a relation
 * that reads its physical table. `ViewRelationNode.fromRelation` keeps it.
 */
function viewRelationOf(table: ViewRelationNode): ViewFromRelation | undefined {
  const known = table.fromTemplate(relationTemplateOf);
  if (known === undefined) {
    return undefined;
  }
  const contexts: Record<string, ContextSlotValue> = {};
  const windowLevels = new Map<QueryRenderContext, ViewFromLevel>();
  for (const level of known.levels) {
    const context = toRenderContext(levelContext(level.tag, level.body, NO_WINDOW));
    contexts[level.slot] = context;
    if (context !== undefined && level.tag !== 'unbound_query') {
      windowLevels.set(context, level);
    }
  }
  return { relation: known.template.bind(contexts), windowLevels };
}

/**
 * The relation of `table` under a reading query without a window, built
 * once per relation; `undefined` for a table that
 * reads its physical table. A level of the relation that reads the window
 * carries the context it takes without one, and {@link relationLevelContext}
 * gives its context under the level that reads the table.
 */
export function viewRelation(table: ViewRelationNode): QueryRelationNode | undefined {
  return table.fromOwner.fromRelation(viewRelationOf)?.relation;
}

/**
 * The context of the level of `table`'s {@link viewRelation} that carries
 * `context` under the reading level whose context is `reading`: the level
 * takes the reading level's window, transform, and selected end, as
 * {@link lowerViewRelation} binds them. `undefined` when the level does not
 * read the window.
 */
export function relationLevelContext(
  table: ViewRelationNode,
  context: QueryRenderContext,
  reading: QueryRenderContext,
): QueryRenderContext | undefined {
  const level = table.fromOwner.fromRelation(viewRelationOf)?.windowLevels.get(context);
  if (level === undefined) {
    return undefined;
  }
  return toRenderContext(
    levelContext(level.tag, level.body, {
      timezone: reading.timezone ?? 'UTC',
      timerange: reading.timerange,
      transform: reading.transform,
      selectedEnd: reading.selectedEnd,
    }),
  );
}

/** Records `tagged` and its nested tagged levels in traversal order. */
function collectLevels(tagged: ViewTaggedQuery, levels: Map<ViewTaggedQuery, ViewFromLevel>): void {
  const { type: tag, value: body } = fromExternalVariant(tagged);
  levels.set(tagged, { slot: `level${levels.size}`, tag, body });
  if (typeof body === 'string') {
    return;
  }
  for (const nested of structuredQueryFroms<ViewTaggedQuery, never, never>(body)) {
    if (isViewTaggedQuery(nested)) {
      collectLevels(nested, levels);
    }
  }
}

/** The context slot of each tagged level. */
type ContextSlotOf = (tagged: ViewTaggedQuery) => QuerySlotNode<ContextSlotValue>;

/** The relation of the top level, with a context slot on each level. */
function relationNode(
  build: QueryBuilder,
  from: ViewTaggedQuery,
  slotOf: ContextSlotOf,
  parser: QueryParser,
  tq: TemplateQueryFactories,
): TemplateInput<QueryRelationNode> {
  const { type: tag, value: body } = fromExternalVariant(from);
  const node = bodyNode(build, body, slotOf, parser, tq);
  if (tag === 'query' && typeof body !== 'string' && hasOnlyKeys(body, JOIN_ONLY)) {
    const read = NodeRead.of(node);
    const relation = read.is('select') ? read.optional('from') : undefined;
    if (relation !== undefined) {
      return relation.wrapped();
    }
  }
  return withContextSlot(node, slotOf(from), tq);
}

/**
 * A nested level in a `from` slot. A `query` level that has only a `from`
 * is that `from`, so a projection over it reads the table or table function
 * call directly. A `SELECT *` level would omit ClickHouse `ALIAS` columns.
 */
function nestedLevelNode(
  build: QueryBuilder,
  from: ViewTaggedQuery,
  slotOf: ContextSlotOf,
  parser: QueryParser,
  tq: TemplateQueryFactories,
): QueryTableExpression | QueryTableNode {
  const { type: tag, value: body } = fromExternalVariant(from);
  if (
    tag === 'query' &&
    typeof body !== 'string' &&
    hasOnlyKeys(body, FROM_ONLY) &&
    'from' in body &&
    body.from !== undefined
  ) {
    return fromSlotNode(build, body.from, slotOf, parser, tq);
  }
  // `structuredQueryToNode` builds with `q`, whose constructors take a
  // nested level's context slot during template preparation; only their
  // types are closed.
  return withContextSlot(
    bodyNode(build, body, slotOf, parser, tq),
    slotOf(from),
    tq,
  ) as QueryTableNode;
}

/**
 * A `from` slot of a level: a nested level, a table name as an identifier, or
 * a table function call as the text or object it is authored as.
 */
function fromSlotNode(
  build: QueryBuilder,
  from: ViewLevelFrom,
  slotOf: ContextSlotOf,
  parser: QueryParser,
  tq: TemplateQueryFactories,
): QueryTableExpression | QueryTableNode {
  if (isViewTaggedQuery(from)) {
    return nestedLevelNode(build, from, slotOf, parser, tq);
  }
  return typeof from === 'string' && tableExpressionTextKind(from, parser, build) === 'name'
    ? tableRelation(build, from)
    : from;
}

const FROM_ONLY: ReadonlySet<string> = new Set(['from']);

const JOIN_ONLY: ReadonlySet<string> = new Set(['from', 'as', ...QUERY_JOIN_TAGS]);

/** Whether a structured level body is a select level with no key outside `keys`. */
function hasOnlyKeys(body: ViewLevelQuery, keys: ReadonlySet<string>): boolean {
  return !isStructuredUnion(body) && Object.keys(body).every((key) => keys.has(key));
}

/**
 * The level's context: a `query` level takes the reading query's window and
 * transform, and a transform on the level replaces the inherited one.
 */
function levelContext(tag: ViewLevelTag, body: ViewLevelBody, ambient: ViewRelationAmbient) {
  const transform =
    (typeof body === 'string' ? undefined : body.timerange?.transform) ?? ambient.transform;
  return queryLevelContext(tag, transform === undefined ? {} : { transform }, {
    timezone: ambient.timezone,
    timerange: ambient.timerange,
    selectedEnd: ambient.selectedEnd,
    roundTimerange: false,
  });
}

/** A level node with `slot` as its context. */
function withContextSlot(
  node: QueryLevelNode,
  slot: QuerySlotNode<ContextSlotValue>,
  tq: TemplateQueryFactories,
): TemplateInput<QueryLevelNode> {
  const read = NodeRead.of(node);
  if (read.is('select')) {
    return tq.select({ ...readBody(read), context: slot });
  }
  if (read.is('set_operation')) {
    return tq.setOperation({ ...readBody(read), context: slot });
  }
  throw new TypeError(`A ${read.kind} node is not a level.`);
}

/**
 * A level body as a level node: SQL text parsed by the dialect, or a
 * structured query lowered with its nested levels. Text the dialect cannot
 * parse is refused: a raw node is not a level, so its tag could not scope it.
 */
function bodyNode(
  build: QueryBuilder,
  body: ViewLevelBody,
  slotOf: ContextSlotOf,
  parser: QueryParser,
  tq: TemplateQueryFactories,
): QueryLevelNode {
  if (typeof body === 'string') {
    const parsed = parser.parseOrRaw(build, body);
    if (!isLevelNode(parsed)) {
      throw new ViewLevelParseError(body);
    }
    return parsed;
  }
  // The level's `timerange` option describes its context, not its query.
  const { timerange: _timerange, ...query } = body;
  return structuredQueryToNode(
    mapStructuredQueryFroms<ViewTaggedQuery, QueryTableNode>(query, (from) =>
      fromSlotNode(build, from, slotOf, parser, tq),
    ),
  );
}
