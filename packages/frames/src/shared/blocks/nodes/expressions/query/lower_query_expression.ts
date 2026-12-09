import mapValues from 'lodash-es/mapValues.js';
import omit from 'lodash-es/omit.js';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { tableExpressionTextKind } from '@noemata/sql/table_expression_text.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { prependMissingGroupByDimensions } from '@noemata/sql/prepend_group_by_dimensions.ts';
import {
  authoredStructuredQueryToNode,
  type NodeStructuredQuery,
  type NodeStructuredSelect,
  type NodeStructuredUnion,
} from '@noemata/sql/structured_query_to_node.ts';
import type { QueryFragment, QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { isQueryFragment } from '@noemata/sql/query_fragment.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryLevelNode,
  QuerySelectNode,
  QueryLiteralNode,
  QueryNode,
  QueryQueryExpressionNode,
  QuerySyntaxNode,
  QueryRowCount,
  QueryTableNode,
  QueryValuesNode,
} from '@noemata/sql/query_node.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import { isLevelNode, q } from '@noemata/sql/query_node.ts';
import type { QueryTemplate, TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import type {
  ContextSlotValue,
  SlotBinding,
  SlotType,
  SlotTypes,
  TemplateInput,
  TemplateSlots,
  TemplateValue,
} from '@noemata/sql/query_template_slot.ts';
import type {
  DynamicQueryGroupByClause,
  DynamicQueryOrderByClause,
  DynamicQuerySelectClause,
  QueryLimitClause,
} from '@noemata/sql/structured_query.ts';
import {
  isStructuredUnion,
  mapJoinFrom,
  structuredQueryFroms,
} from '@noemata/sql/structured_query.ts';
import type {
  AbsoluteTimerange,
  TimeBound,
  TimerangeTransform,
  Timezone,
} from '@noemata/std/timerange/timerange_types.ts';
import { resolveTimeBound } from '@noemata/std/timerange/timerange_utils.ts';
import type { ResolutionOrNone } from '@noemata/std/resolution.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Keys } from '@noemata/std-types/keys.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { QuerySettings } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_settings.ts';
import type {
  AnyQueryExpression,
  AnyQueryInputValue,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import {
  isTaggedQuery,
  taggedToQueryExpr,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { QueryExecutionOptions } from '../../../../db/query_options.ts';
import type { DBQueryContext } from '../../../../db/frame_runtime.ts';
import type { InstanceStatement } from '../../../../db/instance_statement.ts';
import { toRenderContext, withRenderContext } from '../../../../db/render_context.ts';
import { queryLevelContext } from '../../../../db/query_level_context.ts';
import type { QueryLevelOptions, QueryLevelTag } from '../../../../db/query_level_context.ts';
import type { NodeQueryLevel, NodeQueryRunOptions } from './node_query.ts';
import { SubquerySettingsError } from './subquery_settings_error.ts';
import { walkQueryExpressions } from './resolve_query_expressions.ts';
import {
  UnresolvedInlineFromError,
  UnresolvedValueExpressionError,
  UnsupportedCTEExpressionError,
} from './query_errors.ts';

/**
 * A query expression lowered to the tree the view compiler reads: every nested
 * level a select node carrying the render context its own window, resolution,
 * filters and timezone resolve to, and the root level's context beside the node.
 */
export interface LoweredQuery extends QueryExecutionOptions {
  /** The query before the view's CTEs and scalars are compiled in. */
  node: QueryNode;
  /**
   * The instance statement whose query is {@link node}, which plans the
   * occurrence with its prepared form. `null` for a node that the lowering
   * built for the run: no object holds the node after the run, so its compile
   * is not prepared. Every authored query expression lowers to such a node.
   */
  instanceStatement: InstanceStatement | null;
  /** The root level's context: what the compile and the result's time context read. */
  context: DBQueryContext;
  /** The SQL the root was authored as, when it was authored as text. */
  authored?: string;
}

/** The node and root context of a level that an authored query expression lowers to. */
type LoweredLevel = Omit<LoweredQuery, 'instanceStatement'>;

/** The ambient context a query expression and its nested levels resolve against. */
export interface QueryAmbientContext {
  timerange?: AbsoluteTimerange;
  /**
   * The timezone the query aligns its buckets to, and the one the result's
   * `TimeContext` reports. Required: a query runs in some timezone whether or
   * not it has a window, and leaving it to a downstream fallback is what let
   * the database's bucket alignment and the client's grid come from two
   * decisions. `useQuery` supplies `DISPLAY_TIMEZONE`.
   */
  timezone: Timezone;
  /**
   * Whether the levels that read the ambient scope apply the filters of the
   * statement's compile (`ViewCompileOptions.filters`).
   */
  filtered?: boolean;
  /** Reference instant for resolving relative `@expr/unbound_query` bounds. */
  now?: number;
  /**
   * Whether each level expands the window it ends up with to the bucket grid
   * (see {@link expandToBucketGrid}): the ambient window, or an
   * `@expr/unbound_query`'s own.
   */
  roundTimerange: boolean;
}

/** The type of a query expression, such as `@expr/timeseries_query`. */
export type QueryExpressionType = Keys<AnyQueryExpression>;

/** The value of a level that is not SQL text alone: its clauses and options. */
export type StructuredLevelValue = Exclude<AnyQueryInputValue, QueryFragment>;

/** A level's `group_by` once its value expressions are resolved. */
export type LevelGroupBy = DynamicQueryGroupByClause<never, QueryExpressionNode>;

/** The `order_by` of a structured level. */
export type LevelOrderBy = DynamicQueryOrderByClause<QueryExpressionNode>;

/**
 * The rules that a level of one query expression type follows: the options
 * it carries and the dimensions it groups by.
 */
export interface StructuredQueryForm {
  /** The options of a level of this type whose value is `value`, resolved against `now`. */
  levelOptions(value: StructuredLevelValue, now: number): QueryLevelOptions;
  /** The `group_by` of a level of this type whose authored `group_by` is `groupBy`. */
  groupBy(groupBy: LevelGroupBy | undefined): LevelGroupBy | undefined;
  /**
   * The `order_by` of a statement's root level of this type when the level
   * has no `order_by` and no `limit`, or `undefined` for none.
   */
  readonly rootOrderBy: LevelOrderBy | undefined;
  /** Whether a level of this type resolves its own window against `now`. */
  readonly readsOwnWindow: boolean;
}

/** The dialect a query expression lowers in, and the form of each query expression type. */
export interface LoweringForms {
  readonly dialect: QueryDialect;
  form(type: QueryExpressionType): StructuredQueryForm;
}

/**
 * Lowers `expr` to a query node and applies its timerange, resolution, filters, and timezone.
 * With `roundTimerange`, each level expands its window to the bucket grid (see
 * {@link expandToBucketGrid}) before the bucket width is derived.
 *
 * The levels are lowered once into a template with a context slot on each nested level, and each
 * call binds the nested levels' render contexts. A `select`, `where`, `group_by`, `order_by`, or
 * `limit` that holds an `@expr/*` value is a slot of the template too, and each call binds the
 * clause nodes that the value of `expr` lowers to. The root level's context is
 * {@link LoweredQuery.context}, so a structured expression of one level without `@expr/*` values
 * lowers to the node its lowering holds, and a call builds no node. `authored` returns the lowerings of a structured
 * expression, which the authored query node keeps for the dialect. An expression that is SQL
 * text lowers to its interned statement leaf, with the root level's context beside it in
 * {@link LoweredQuery.context}, so a call builds no node. A nested level with SQL text lowers
 * to the parse of its interned statement. Text that binds parameters or does not parse to a
 * level is lowered from `expr` on every call.
 *
 * A call stores nothing in an interning table. The nodes it builds are those the chain of
 * the lowerings' builders holds, or new nodes that no table stores
 * ({@link AuthoredLowerings.lookups}). The table of a definition holds the statement of
 * the text the definition authors; text that an expression computes is parsed on each call.
 */
export function lowerQueryExpression(
  expr: AnyQueryExpression,
  ambient: QueryAmbientContext,
  forms: LoweringForms,
  authored: () => AuthoredLowerings,
): LoweredQuery {
  // Resolved once and threaded into nested levels, so every relative bound in
  // the tree resolves against the same instant. The reactive caller
  // (`useResolvedQuery`) supplies `now`, sampled per timerange emission, so a
  // relative window doesn't drift — and re-key its query — on unrelated
  // emissions; the fallback covers direct, non-reactive callers.
  const now = ambient.now ?? Date.now();
  const bound = queryLowering(expr, forms, authored);
  const settings: QuerySettings = {};
  let lowered: LoweredLevel;
  if (bound === null) {
    lowered = lowerLevel(
      expr,
      { ...ambient, now, settings, forms, build: authored().lookups },
      'statement',
    );
  } else {
    applyLevelSettings(expr, 'statement', settings, forms.dialect);
    lowered =
      'statement' in bound
        ? {
            node: bound.statement,
            context: queryLevelContext(
              LEVEL_TAGS[fromExternalVariant(expr).type],
              levelOptions(expr, now, forms),
              ambient,
            ),
            authored: bound.statement.text,
          }
        : bindLowering(bound, expr, ambient, now, forms);
  }
  const { value } = fromExternalVariant(expr);
  const options: QueryExecutionOptions =
    typeof value === 'object' && value !== null
      ? {
          ...('timeout' in value &&
            value.timeout !== undefined && {
              timeout: { ms: value.timeout.ms, onTimeout: value.timeout.on_timeout },
            }),
          ...('all_columns' in value &&
            value.all_columns !== undefined && { allColumns: value.all_columns }),
        }
      : {};
  return {
    ...lowered,
    instanceStatement: null,
    ...options,
    ...(Object.keys(settings).length > 0 && { settings }),
  };
}

/** Each query expression's level tag. */
const LEVEL_TAGS: Record<QueryExpressionType, QueryLevelTag> = {
  '@expr/query': 'query',
  '@expr/unbound_query': 'unbound_query',
  '@expr/range_query': 'range_query',
  '@expr/timeseries_query': 'timeseries_query',
};

type LevelAmbient = QueryAmbientContext & {
  now: number;
  settings: QuerySettings;
  forms: LoweringForms;
  /** The builders of the nodes of the level, which store nothing; see {@link AuthoredLowerings.lookups}. */
  build: QueryBuilder;
  /** The enclosing level's transform, which a nested level inherits when rendered. */
  transform?: TimerangeTransform;
};

/** Lowers a nested tagged query to a query node. */
type LowerNested = (tagged: TaggedQuery) => QueryNode;

/**
 * Lowers a level with the render context resolved from `ambient`, attached
 * to the node of a subquery and returned beside the node of a statement.
 */
function lowerLevel(
  expr: AnyQueryExpression,
  ambient: LevelAmbient,
  position: 'statement' | 'subquery',
): LoweredLevel {
  applyLevelSettings(expr, position, ambient.settings, ambient.forms.dialect);
  const { type } = fromExternalVariant(expr);
  const level = queryLevelContext(
    LEVEL_TAGS[type],
    levelOptions(expr, ambient.now, ambient.forms),
    ambient,
  );
  const nestedAmbient = { ...ambient, transform: level.transform ?? ambient.transform };
  const body = lowerBody(
    expr,
    (tagged) => lowerLevel(taggedToQueryExpr(tagged), nestedAmbient, 'subquery').node,
    ambient.forms,
    ambient.build,
    position === 'statement',
  );
  return {
    // The compile reads the context of a statement's root level from `context`.
    node:
      position === 'statement' ? body.node : withRenderContext(body.node, toRenderContext(level)),
    context: level,
    ...(body.authored !== undefined ? { authored: body.authored } : {}),
  };
}

/**
 * Rejects execution options on subqueries and merges each level's settings
 * into the statement settings.
 */
function applyLevelSettings(
  expr: AnyQueryExpression,
  position: 'statement' | 'subquery',
  settings: QuerySettings,
  dialect: QueryDialect,
): void {
  const { value } = fromExternalVariant(expr);
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (
    position === 'subquery' &&
    (('settings' in value && value.settings !== undefined) ||
      ('timeout' in value && value.timeout !== undefined) ||
      ('all_columns' in value && value.all_columns !== undefined))
  ) {
    throw new SubquerySettingsError();
  }
  if ('settings' in value && value.settings !== undefined) {
    normalizeSettings(settings, value.settings, dialect);
  }
}

/** A query level, its render-context slot, and its enclosing level. */
interface LoweringLevel {
  /**
   * The level's context slot, or `null` for the root level of a statement:
   * the compile receives that context as {@link LoweredQuery.context}.
   */
  slot: string | null;
  /** The level as the lowering was built from it. */
  expr: AnyQueryExpression;
  /** The index of the enclosing level in {@link QueryLowering.levels}; `null` for the root. */
  parent: number | null;
}

/**
 * A query expression lowered once: a template with a context slot on each
 * level that has a {@link LoweringLevel.slot} and a slot for each
 * {@link ValueSlot} it was built with, or the query node itself when the
 * lowering has no slots.
 */
export type QueryLowering = (
  | { template: QueryTemplate<SlotTypes, QueryQueryExpressionNode> }
  | { node: QueryQueryExpressionNode }
) & {
  /** Query levels in pre-order, with each parent before its nested levels. */
  levels: readonly LoweringLevel[];
};

/** Passes the template or the node of `lowering` to `mark`. The levels are authored data. */
function markLowering(lowering: QueryLowering | null, mark: InternedMark): void {
  if (lowering === null) {
    return;
  }
  if ('template' in lowering) {
    lowering.template.markInterned(mark);
  } else {
    mark.node(lowering.node);
  }
}

/**
 * The query of `lowering` with `values` in its value slots and
 * `context(index)` in the context slot of the level at `index`.
 */
function loweredNode(
  lowering: QueryLowering,
  values: Readonly<Record<string, TemplateValue>>,
  context: (index: number) => ContextSlotValue,
): QueryQueryExpressionNode {
  if ('node' in lowering) {
    return lowering.node;
  }
  const bindings: Record<string, SlotBinding> = { ...values };
  lowering.levels.forEach(({ slot }, index) => {
    if (slot !== null) {
      bindings[slot] = context(index);
    }
  });
  return lowering.template.bind(bindings);
}

/**
 * An expression that is the SQL text of an interned statement which parses to
 * a level or a `VALUES` constructor: the statement leaf is the lowered node,
 * and the root level's context is a value beside it.
 */
interface TextLowering {
  readonly statement: QuerySyntaxNode<'statement'>;
}

/** A lowering and the values `expr` binds to its value slots. */
interface BoundLowering {
  readonly lowering: QueryLowering;
  readonly values: Readonly<Record<string, TemplateValue>>;
  /** The levels of the expression, in the pre-order of {@link levelExpressions}. */
  readonly levels: readonly AnyQueryExpression[];
}

/**
 * The lowering `expr` binds: its statement leaf when `expr` is SQL text
 * ({@link AuthoredLowerings.statement}), and otherwise the one of `authored`
 * for the value slots of `expr`. `null` when `expr` is lowered on every call.
 */
function queryLowering(
  expr: AnyQueryExpression,
  forms: LoweringForms,
  authored: () => AuthoredLowerings,
): TextLowering | BoundLowering | null {
  const text = levelText(fromExternalVariant(expr).value);
  if (text === null) {
    return null;
  }
  if (text !== undefined) {
    const statement = authored().statement(text);
    const parsed = statement.parseStatement(forms.dialect.context);
    return isLevelNode(parsed) || parsed.kind === 'values' ? { statement } : null;
  }
  const lowerings = authored();
  const levels = levelExpressions(expr);
  const { slots, values } = valueBindings(levels, lowerings.clauses, forms, lowerings.lookups);
  const lowering = lowerings.lowering(slots);
  return lowering === null ? null : { lowering, values, levels };
}

/**
 * The SQL text of a level: the text when it binds no parameters, `null` when
 * it binds some, and `undefined` for a structured level.
 */
function levelText(value: unknown): string | null | undefined {
  let text: QueryFragmentObject;
  if (isQueryFragment(value)) {
    text = toFragmentObject(value);
  } else if (
    typeof value === 'object' &&
    value !== null &&
    'sql' in value &&
    typeof value.sql === 'string'
  ) {
    text = value as QueryFragmentObject;
  } else {
    return undefined;
  }
  return text.parameters === undefined || Object.keys(text.parameters).length === 0
    ? text.sql
    : null;
}

/**
 * Lowers each level of `expr` once and puts a context slot in each level
 * except the root of a statement, and a slot for each of `values` in its
 * clause. A statement of one level without values lowers to its node without
 * a template. `null` when a tagged query object appears at two positions, or
 * a level's text binds parameters or does not parse to a level.
 *
 * `build` are the builders of the owner of the lowering: the cached builders
 * of a definition, whose table then holds the nodes of the skeleton, or
 * uncached builders for a lowering that a run owns.
 */
export function buildLowering(
  expr: AnyQueryExpression,
  forms: LoweringForms,
  position: 'statement' | 'subquery',
  build: QueryBuilder,
  values: readonly ValueSlot[] = [],
): QueryLowering | null {
  const levels: LoweringLevel[] = [];
  const indices = new Map<object, number>();
  if (!collectLevels(expr, expr, null, levels, indices, forms.dialect, build)) {
    return null;
  }
  if (position === 'statement') {
    levels[0]!.slot = null;
  }
  const types: Record<string, SlotType> = {};
  for (const { slot } of levels) {
    if (slot !== null) {
      types[slot] = 'context';
    }
  }
  for (const { name, field } of values) {
    types[name] = VALUE_SLOT_TYPES[field];
  }
  if (levels.length === 1 && levels[0]!.slot === null && values.length === 0) {
    return { node: lowerSkeletonLevel(expr, position, [], forms, build, noNestedLevel), levels };
  }
  const template = q.template('statement', types, (slots, tq) => {
    const lowerSlotted = (
      key: object,
      position: 'statement' | 'subquery',
    ): TemplateInput<QueryQueryExpressionNode> => {
      const index = indices.get(key)!;
      const { slot, expr: levelExpr } = levels[index]!;
      const levelValues = values.filter((value) => value.level === index);
      const node = lowerSkeletonLevel(
        levelExpr,
        position,
        levelValues,
        forms,
        build,
        // `authoredStructuredQueryToNode` builds with `build`, whose constructors take a
        // nested level's context slot during template preparation; only their
        // types are closed.
        (tagged) => lowerSlotted(tagged, 'subquery') as QueryLevelNode,
      );
      if (node.kind === 'values') {
        // A `VALUES` constructor reads no table, so it takes no context.
        return node;
      }
      const context = slot === null ? null : (slots[slot] as QuerySlotNode<ContextSlotValue>);
      if (levelValues.length > 0) {
        return withValueSlots(node, levelValues, slots, context, tq);
      }
      return context === null ? node : withContextSlot(node, context, tq);
    };
    return lowerSlotted(expr, position);
  });
  return { template, levels };
}

/** The nested-level lowering of a level that {@link collectLevels} found no nested levels in. */
function noNestedLevel(): never {
  throw new TypeError('A query level without nested levels lowered a nested level.');
}

/**
 * `levelExpr`, a level of a skeleton, lowered at `position` with `nested`
 * lowering its nested levels. A level whose items a slot of `levelValues`
 * supplies is lowered without its `select`.
 */
function lowerSkeletonLevel(
  levelExpr: AnyQueryExpression,
  position: 'statement' | 'subquery',
  levelValues: readonly ValueSlot[],
  forms: LoweringForms,
  build: QueryBuilder,
  nested: (tagged: TaggedQuery) => QueryLevelNode,
): QueryLevelNode | QueryValuesNode {
  const { dialect } = forms;
  if (position === 'subquery') {
    // A subquery declares no statement settings; the statement's are read on each call.
    applyLevelSettings(levelExpr, position, {}, dialect);
  }
  const text = levelText(fromExternalVariant(levelExpr).value);
  const node =
    typeof text === 'string'
      ? build.syntax.statement(text).parseStatement(dialect.context)
      : lowerBody(
          // A slot supplies the items of this level, so its `select` is not
          // lowered here: it may only be valid with the `group_by` of a call,
          // as a grouping label is.
          levelValues.some(({ field }) => field === 'items') ? withoutSelect(levelExpr) : levelExpr,
          nested,
          forms,
          build,
          // A value slot that supplies the order or the limit leaves the order to the call.
          position === 'statement' && !levelValues.some(({ field }) => ORDER_FIELDS.has(field)),
        ).node;
  if (node.kind !== 'values' && !isLevelNode(node)) {
    throw new TypeError(`A query level lowered to a ${node.kind} node.`);
  }
  return node;
}

/** `level`, a structured level, without its `select`. */
function withoutSelect(level: AnyQueryExpression): AnyQueryExpression {
  const { type, value } = fromExternalVariant(level);
  const clauses: Record<string, unknown> = { ...(value as object) };
  delete clauses.select;
  return { [type]: clauses } as AnyQueryExpression;
}

/**
 * Records `expr` and its nested tagged levels in pre-order, each with a
 * context slot. Returns `false` when a tagged query object appears at
 * multiple positions, or a level's text binds parameters or does not parse to
 * a level, because those trees cannot use context slots safely.
 */
function collectLevels(
  key: object,
  expr: AnyQueryExpression,
  parent: number | null,
  levels: LoweringLevel[],
  indices: Map<object, number>,
  dialect: QueryDialect,
  build: QueryBuilder,
): boolean {
  const { value } = fromExternalVariant(expr);
  if (indices.has(key)) {
    return false;
  }
  const text = levelText(value);
  if (text === null) {
    return false;
  }
  if (text !== undefined) {
    const parsed = build.syntax.statement(text).parseStatement(dialect.context);
    if (!isLevelNode(parsed) && parsed.kind !== 'values') {
      return false;
    }
  }
  const index = levels.length;
  indices.set(key, index);
  levels.push({ slot: `level${index}`, expr, parent });
  return (
    text !== undefined ||
    structuredQueryFroms(value as NodeStructuredQuery).every(
      (from) =>
        !isTaggedQuery(from) ||
        collectLevels(from, taggedToQueryExpr(from), index, levels, indices, dialect, build),
    )
  );
}

/**
 * The levels of `expr` in the pre-order of {@link collectLevels}: the
 * reconstruction a lowering binds has the levels of the skeleton it was
 * built from.
 */
function levelExpressions(expr: AnyQueryExpression): AnyQueryExpression[] {
  const levels: AnyQueryExpression[] = [];
  const visit = (level: AnyQueryExpression): void => {
    levels.push(level);
    const { value } = fromExternalVariant(level);
    if (levelText(value) !== undefined) {
      return;
    }
    for (const from of structuredQueryFroms(value as NodeStructuredQuery)) {
      if (isTaggedQuery(from)) {
        visit(taggedToQueryExpr(from));
      }
    }
  };
  visit(expr);
  return levels;
}

/** The clauses of a level that an `@expr/*` value can supply. */
const VALUE_CLAUSES = ['select', 'where', 'group_by', 'order_by', 'limit'] as const;

/** A clause of a level that an `@expr/*` value can supply. */
type ValueClause = (typeof VALUE_CLAUSES)[number];

/** The clauses of each level, in the pre-order of {@link levelExpressions}, that hold an `@expr/*` value. */
export type ValueClauses = ReadonlyArray<readonly ValueClause[]>;

/**
 * The clauses of each level of `authored` that hold an `@expr/*` value: the
 * clauses that `skeleton`, the walk's skeleton of `authored`, leaves out.
 * Empty when no level holds one.
 */
export function valueClauses(
  authored: AnyQueryExpression,
  skeleton: AnyQueryExpression,
): ValueClauses {
  const authoredLevels = levelExpressions(authored);
  const skeletonLevels = levelExpressions(skeleton);
  const clauses = authoredLevels.map((level, index) => {
    const { value } = fromExternalVariant(level);
    const kept = fromExternalVariant(skeletonLevels[index]!).value;
    if (typeof value !== 'object' || isQueryFragment(value) || isQueryFragment(kept)) {
      return [];
    }
    return VALUE_CLAUSES.filter((clause) => clause in value && !(clause in kept));
  });
  return clauses.some((level) => level.length > 0) ? clauses : [];
}

/** A field of a level's body that a value slot fills. */
type ValueField = 'items' | 'where' | 'group_by' | 'order_by' | 'fetch' | 'offset';

/** The slot type of each {@link ValueField}. */
const VALUE_SLOT_TYPES = {
  items: { list: 'select_item' },
  where: 'expression',
  group_by: { list: 'grouping_element' },
  order_by: { list: 'sort' },
  // A literal slot, so that the compiled statement keeps it in place for every count.
  fetch: 'number',
  offset: 'number',
} as const satisfies Record<ValueField, SlotType>;

/** A slot of a lowering that holds a field of a level's body, which an `@expr/*` value supplies. */
export interface ValueSlot {
  /** The index of the level in {@link QueryLowering.levels}. */
  readonly level: number;
  readonly field: ValueField;
  /** The slot name: unique per level and field. */
  readonly name: string;
}

/** The value slots of a call and the values it binds to them. */
interface ValueBindings {
  readonly slots: readonly ValueSlot[];
  readonly values: Readonly<Record<string, TemplateValue>>;
}

/** The bindings of an expression without value clauses. */
const NO_VALUES: ValueBindings = { slots: [], values: {} };

/**
 * The value slots of `expr`, a reconstruction whose levels hold the values of
 * `clauses`, and the clause nodes those values lower to. A clause that a value
 * leaves out, such as a `where` of `''`, has no slot. A `select` has a slot
 * when its level's `select` or `group_by` holds a value, because the
 * `group_by` dimensions are prepended to the `select`.
 */
function valueBindings(
  levels: readonly AnyQueryExpression[],
  clauses: ValueClauses,
  forms: LoweringForms,
  build: QueryBuilder,
): ValueBindings {
  if (clauses.length === 0) {
    return NO_VALUES;
  }
  const slots: ValueSlot[] = [];
  const values: Record<string, TemplateValue> = {};
  levels.forEach((levelExpr, level) => {
    const levelClauses = clauses[level]!;
    if (levelClauses.length === 0) {
      return;
    }
    const { type, value } = fromExternalVariant(levelExpr);
    const body = lowerSelectClauses(
      forms.form(type),
      valueClauseInputs(value as Partial<StructuredSelectClauses>, levelClauses),
      build,
    );
    for (const field of new Set(levelClauses.flatMap((clause) => CLAUSE_FIELDS[clause]))) {
      const fieldValue = valueFieldOf(body, field);
      if (fieldValue !== undefined) {
        const name = `value${level}_${field}`;
        slots.push({ level, field, name });
        values[name] = fieldValue;
      }
    }
  });
  return { slots, values };
}

/**
 * The fields of a level's body that the value of each clause fills. A
 * `select` field is filled when the `group_by` holds a value too, because the
 * `group_by` dimensions are prepended to the `select`.
 */
const CLAUSE_FIELDS = {
  select: ['items'],
  group_by: ['items', 'group_by'],
  where: ['where'],
  order_by: ['order_by'],
  limit: ['fetch', 'offset'],
} as const satisfies Record<ValueClause, readonly ValueField[]>;

/**
 * The clauses of `value` that `clauses` names, resolved for
 * {@link lowerSelectClauses}, with the `select` and `group_by` together when
 * either is named.
 */
function valueClauseInputs(
  value: Partial<StructuredSelectClauses>,
  clauses: readonly ValueClause[],
): StructuredSelectClauses {
  const inputs: StructuredSelectClauses = {};
  if (clauses.includes('select') || clauses.includes('group_by')) {
    const select = resolveSelectSlot(value.select);
    const groupBy = resolveGroupBySlot(value.group_by);
    if (select !== undefined) {
      inputs.select = select;
    }
    if (groupBy !== undefined) {
      inputs.group_by = groupBy;
    }
  }
  if (clauses.includes('where') && value.where !== undefined) {
    inputs.where = value.where;
  }
  if (clauses.includes('order_by')) {
    const orderBy = resolveOrderBySlot(value.order_by);
    if (orderBy !== undefined) {
      inputs.order_by = orderBy;
    }
  }
  if (clauses.includes('limit')) {
    const limit = resolveLimitSlot(value.limit);
    if (limit !== undefined) {
      inputs.limit = limit;
    }
  }
  return inputs;
}

/** The value a slot of `field` binds from `body`, or `undefined` when the clause is left out. */
function valueFieldOf(
  body: Omit<QuerySelectNode['body'], 'from'>,
  field: ValueField,
): TemplateValue | undefined {
  switch (field) {
    case 'fetch':
      return body.fetch === undefined ? undefined : rowCountSlotValue(body.fetch.count);
    case 'offset':
      return body.offset === undefined ? undefined : rowCountSlotValue(body.offset);
    case 'group_by':
      // The slot holds the grouping elements; the select wraps them in its clause node.
      return body.group_by === undefined ? undefined : [...body.group_by.elements];
    default:
      return body[field];
  }
}

/**
 * A row count as the number literal a value slot holds. A resolved `limit` is
 * a number (`validateResolvedLimit`), so its counts are numbers.
 */
function rowCountSlotValue(count: QueryRowCount): QueryLiteralNode {
  if (typeof count !== 'number') {
    throw new TypeError('A resolved limit lowered to a row count that is not a number.');
  }
  return q.uncached.number(count);
}

/**
 * `node`, a level lowered from a skeleton, with the slots of `values` in
 * their fields and `context` as its context, or no context when `context` is
 * `null`. A union level without a `with`, `order_by`, or `limit` of its own
 * is the relation of a `SELECT *` that holds the slots.
 */
function withValueSlots(
  node: QueryLevelNode,
  values: readonly ValueSlot[],
  slots: TemplateSlots<SlotTypes>,
  context: QuerySlotNode<ContextSlotValue> | null,
  tq: TemplateQueryFactories,
): TemplateInput<QueryLevelNode> {
  const select: QuerySelectNode['body'] =
    node.kind === 'select' ? node.body : { items: [SELECT_STAR], from: node };
  const filled: Partial<Record<ValueField, unknown>> = {};
  for (const { field, name } of values) {
    filled[field] = slots[name];
  }
  // The fields in the order `structuredQueryToNode` writes them, then the context.
  const body: Record<string, unknown> = { items: filled.items ?? select.items, from: select.from };
  const copy = (name: string, value: unknown): void => {
    if (value !== undefined) {
      body[name] = value;
    }
  };
  copy('with', select.with);
  copy('where', filled.where ?? select.where);
  copy('group_by', filled.group_by ?? select.group_by);
  copy('having', select.having);
  copy('order_by', filled.order_by ?? select.order_by);
  copy('fetch', filled.fetch === undefined ? select.fetch : { count: filled.fetch });
  copy('offset', filled.offset ?? select.offset);
  if (context !== null) {
    body.context = context;
  }
  return tq.select(body as TemplateInput<QuerySelectNode['body']>);
}

/**
 * The lowerings of an authored structured expression in one dialect: one
 * template for each set of value slots a reconstruction binds. The sets are
 * bounded by the clauses that hold values, because a slot's type is fixed
 * by its clause and a call varies only in which clauses its values leave out.
 */
export class AuthoredLowerings implements InternedHolder {
  readonly #skeleton: AnyQueryExpression;
  readonly #forms: LoweringForms;
  readonly #build: QueryBuilder;
  /** The SQL text of the skeleton when it is text without parameters; see {@link statement}. */
  readonly #text: string | null | undefined;
  /** The clauses of each level that hold an `@expr/*` value. */
  readonly clauses: ValueClauses;
  /** The lowering for each set of value slot names, joined by `,`. */
  readonly #lowerings = new Map<string, QueryLowering | null>();

  /**
   * `build` are the builders of the owner of the lowerings: the cached
   * builders of the definition node that keeps them, whose table then holds
   * the nodes of the skeleton, or uncached builders for the lowerings of a
   * node that a render or a run builds.
   */
  constructor(
    authored: AnyQueryExpression,
    skeleton: AnyQueryExpression,
    forms: LoweringForms,
    build: QueryBuilder,
  ) {
    this.#skeleton = skeleton;
    this.#forms = forms;
    this.#build = build;
    this.#text = levelText(fromExternalVariant(skeleton).value);
    this.clauses = valueClauses(authored, skeleton);
  }

  /** Passes the lowerings built so far to `mark`. The skeleton is authored data. */
  markInterned(mark: InternedMark): void {
    for (const lowering of this.#lowerings.values()) {
      markLowering(lowering, mark);
    }
  }

  /**
   * The builders of the nodes that a call builds from the values of a
   * reconstruction. They read the chain of the owner's table and store
   * nothing, so no value of a render or a run stays in a table.
   */
  get lookups(): QueryBuilder {
    return this.#build.layer.uncached;
  }

  /**
   * The statement leaf of `text`, the SQL text of a reconstruction. The
   * owner's builders build the leaf of the text that the skeleton authors,
   * so the table of a definition holds that statement and keeps its parse.
   * Any other text is the value of an expression: its leaf is the one the
   * chain holds, or a new leaf that no table stores, whose text is parsed on
   * each call.
   */
  statement(text: string): QuerySyntaxNode<'statement'> {
    return text === this.#text
      ? this.#build.syntax.statement(text)
      : this.lookups.syntax.statement(text);
  }

  /** The name of the dialect the lowerings are built in. */
  get dialect(): string {
    return this.#forms.dialect.name;
  }

  /** The lowering with `slots` as its value slots, or `null` when the skeleton has none. */
  lowering(slots: readonly ValueSlot[]): QueryLowering | null {
    const key = slots.map(({ name }) => name).join(',');
    let lowering = this.#lowerings.get(key);
    if (lowering === undefined) {
      lowering = buildLowering(this.#skeleton, this.#forms, 'statement', this.#build, slots);
      this.#lowerings.set(key, lowering);
    }
    return lowering;
  }
}

/**
 * Binds the render context of each level of `lowering`, read from the levels
 * of `expr` and resolved against `ambient` by {@link levelContexts}.
 */
function bindLowering(
  { lowering, values: bound, levels: exprs }: BoundLowering,
  expr: AnyQueryExpression,
  ambient: QueryAmbientContext,
  now: number,
  forms: LoweringForms,
): LoweredLevel {
  if (exprs.length !== lowering.levels.length) {
    throw new TypeError('A query expression has levels its lowering was not built with.');
  }
  const contexts = levelContexts(
    lowering.levels.map(({ parent }, index) => ({
      tag: LEVEL_TAGS[fromExternalVariant(exprs[index]!).type],
      options: levelOptions(exprs[index]!, now, forms),
      parent,
    })),
    ambient,
    now,
    null,
  );
  const text = levelText(fromExternalVariant(expr).value);
  return {
    node: loweredNode(lowering, bound, (index) => toRenderContext(contexts[index]!)),
    context: contexts[0]!,
    ...(typeof text === 'string' && { authored: text }),
  };
}

/**
 * Resolves each level's context against `ambient`, in level order. A nested
 * level inherits the transform of its enclosing level. An entry of `options`
 * replaces the options of the level at its index; a level without an entry,
 * or every level when `options` is `null`, reads its own.
 */
export function levelContexts(
  levels: readonly NodeQueryLevel[],
  ambient: QueryAmbientContext,
  now: number,
  options: NodeQueryRunOptions | null,
): DBQueryContext[] {
  if (options !== null && options.length > levels.length) {
    throw new TypeError('A node query run gives options for more levels than the query has.');
  }
  const contexts: DBQueryContext[] = [];
  const transforms: Array<TimerangeTransform | undefined> = [];
  for (let index = 0; index < levels.length; index++) {
    const { tag, parent, options: own } = levels[index]!;
    const inherited = parent === null ? undefined : transforms[parent];
    const resolved = options?.[index] ?? own;
    const context = queryLevelContext(
      tag,
      typeof resolved === 'function' ? resolved(now) : resolved,
      {
        timezone: ambient.timezone,
        timerange: ambient.timerange,
        filtered: ambient.filtered,
        roundTimerange: ambient.roundTimerange,
        transform: inherited,
      },
    );
    contexts.push(context);
    transforms.push(context.transform ?? inherited);
  }
  return contexts;
}

/**
 * A structured sub-query lowered once for a node query that reads it as a relation.
 */
export interface AuthoredRelation {
  /**
   * The levels in pre-order with the sub-query first. The first level's
   * parent is `null`, and every other parent indexes this list.
   */
  levels: readonly NodeQueryLevel[];
  /**
   * The query expressions the levels read as external tables, under the
   * identifiers the structured query walk assigns to a `from:` sub-query.
   */
  tables: ReadonlyArray<readonly [string, AbstractExpression]>;
  /** The relation with the render context of each level, in level order. */
  bind(contexts: readonly ContextSlotValue[]): QueryQueryExpressionNode;
  /** Passes the lowering that {@link bind} binds to `mark`. */
  markInterned(mark: InternedMark): void;
}

/**
 * Lowers `tagged`, a structured sub-query in a statement's `from:`, with a context slot for each level.
 * Returns `null` when a level holds SQL text, a tagged object appears at two positions, or a value position holds an expression.
 * `build` are the builders of the owner of the relation; see {@link buildLowering}.
 */
export function lowerAuthoredRelation(
  tagged: TaggedQuery,
  forms: LoweringForms,
  build: QueryBuilder,
): AuthoredRelation | null {
  const walked = walkQueryExpressions({ '@expr/query': { from: tagged } } as AnyQueryExpression);
  if (walked.valueExpressions.length > 0) {
    return null;
  }
  const { value } = fromExternalVariant(walked.reconstruct([]) as AnyQueryExpression);
  const relation = taggedToQueryExpr((value as { from: TaggedQuery }).from);
  if (
    levelExpressions(relation).some(
      (level) => levelText(fromExternalVariant(level).value) !== undefined,
    )
  ) {
    return null;
  }
  const lowering = buildLowering(relation, forms, 'subquery', build);
  if (lowering === null) {
    return null;
  }
  const { levels } = lowering;
  return {
    levels: levels.map(({ expr, parent }) => {
      const { type } = fromExternalVariant(expr);
      return {
        tag: LEVEL_TAGS[type],
        options: forms.form(type).readsOwnWindow
          ? (now) => levelOptions(expr, now, forms)
          : levelOptions(expr, 0, forms),
        parent,
      };
    }),
    tables: walked.tableBindings,
    bind: (contexts) => loweredNode(lowering, NO_VALUES.values, (index) => contexts[index]),
    markInterned: (mark) => markLowering(lowering, mark),
  };
}

/** The clauses of a structured select level other than `from`, `with`, and the joins. */
export type StructuredSelectClauses = Pick<
  NodeStructuredSelect,
  'select' | 'where' | 'group_by' | 'order_by' | 'limit'
>;

/**
 * `clauses` of a statement's root level of `form`, with the form's
 * {@link StructuredQueryForm.rootOrderBy} as the `order_by` when the clauses
 * have no `order_by` and no `limit`.
 */
export function rootLevelClauses(
  form: StructuredQueryForm,
  clauses: StructuredSelectClauses,
): StructuredSelectClauses {
  const orderBy = levelOrderBy(form, clauses.order_by, clauses.limit);
  return orderBy === clauses.order_by ? clauses : { ...clauses, order_by: orderBy };
}

/**
 * The `order_by` of a statement's root level of `form`: `orderBy`, or the
 * form's {@link StructuredQueryForm.rootOrderBy} when the level has no
 * `order_by` and no `limit`.
 */
function levelOrderBy(
  form: StructuredQueryForm,
  orderBy: LevelOrderBy | undefined,
  limit: unknown,
): LevelOrderBy | undefined {
  return orderBy === undefined && limit === undefined ? form.rootOrderBy : orderBy;
}

/** Placeholder relation removed from the lowered select body. */
const CLAUSES_RELATION = '__clauses';

/**
 * Lowers select `clauses` for a level of `form`, applying the same group-by
 * rules as {@link lowerQueryExpression}, with `build` as the builders of the
 * structured select: the cached builders of the owner's table for authored
 * clauses, and uncached builders for clause values a call resolves.
 */
export function lowerSelectClauses(
  form: StructuredQueryForm,
  clauses: StructuredSelectClauses,
  build: QueryBuilder,
): Omit<QuerySelectNode['body'], 'from'> {
  const groupBy = form.groupBy(clauses.group_by);
  const node = authoredStructuredQueryToNode(
    prependMissingGroupByDimensions({
      ...clauses,
      from: CLAUSES_RELATION,
      ...(groupBy !== undefined && { group_by: groupBy }),
    }),
    build,
  );
  const { from: _from, ...body } = node.body;
  return body;
}

/** A level node with `slot` as its context. */
function withContextSlot(
  node: QueryLevelNode,
  slot: QuerySlotNode<ContextSlotValue>,
  tq: TemplateQueryFactories,
): TemplateInput<QueryLevelNode> {
  return node.kind === 'select'
    ? tq.select({ ...node.body, context: slot })
    : tq.setOperation({ ...node.body, context: slot });
}

/**
 * The options a non-fragment input carries, resolved to plain values by the
 * form of its type: `resolution`, `timerange.transform`, and an
 * `@expr/unbound_query`'s own window. They describe the level rather than its
 * SQL.
 */
function levelOptions(
  expr: AnyQueryExpression,
  now: number,
  forms: LoweringForms,
): QueryLevelOptions {
  const { type, value } = fromExternalVariant(expr);
  return isQueryFragment(value) ? {} : forms.form(type).levelOptions(value, now);
}

/** The value fields that supply a level's order or limit. */
const ORDER_FIELDS: ReadonlySet<ValueField> = new Set([
  ...CLAUSE_FIELDS.order_by,
  ...CLAUSE_FIELDS.limit,
]);

/**
 * The level's body as a node, with its options left to {@link levelOptions}.
 * A level that `takesRootOrder` and has no `order_by` and no `limit` orders
 * by its form's {@link StructuredQueryForm.rootOrderBy}.
 */
function lowerBody(
  expr: AnyQueryExpression,
  nested: LowerNested,
  forms: LoweringForms,
  build: QueryBuilder,
  takesRootOrder: boolean,
): { node: QueryNode; authored?: string } {
  const { dialect } = forms;
  const { type, value } = fromExternalVariant(expr);

  // Plain text or strict `{ sql, parameters? }` form — no options to peel off.
  if (isQueryFragment(value)) {
    return authoredText(value, dialect, build);
  }

  // `QueryObject` + options (`{ sql, parameters?, resolution?, timerange? }`):
  // the options are lifted by `levelOptions`, so the fragment is what is left.
  if ('sql' in value && typeof (value as { sql?: unknown }).sql === 'string') {
    const queryObject = value as { sql: string; parameters?: Record<string, unknown> };
    return authoredText(
      { sql: queryObject.sql, parameters: queryObject.parameters },
      dialect,
      build,
    );
  }

  const query = value;
  const limit = resolveLimitSlot(query.limit);
  const authoredOrderBy = resolveOrderBySlot(query.order_by);
  const withClause = query.with
    ? mapValues(query.with, (entry) => {
        if ('cse' in entry) {
          return entry;
        }
        return { ...entry, cte: lowerCTESlot(entry.cte, nested) };
      })
    : undefined;

  // A union level has no clauses of its own to shape: each arm is a nested
  // level or a relation, and the level's `order_by` and `limit` apply to the
  // combined rows.
  if (isStructuredUnion(query)) {
    const resolved: NodeStructuredUnion = {
      ...omit(query, 'settings', 'resolution', 'timerange', 'union_all', 'limit', 'order_by'),
      union_all: query.union_all.map((arm) => lowerArm(arm, nested, build, dialect)),
      with: withClause,
      ...(limit !== undefined ? { limit } : {}),
      ...(authoredOrderBy !== undefined ? { order_by: authoredOrderBy } : {}),
    };
    return { node: authoredStructuredQueryToNode(resolved, build) };
  }

  // Narrow the value positions back to literals — the walk resolved any
  // expressions before this ran, so an expression surviving here is an
  // invariant failure the slot resolvers surface.
  const select = resolveSelectSlot(query.select);
  const groupBy = forms.form(type).groupBy(resolveGroupBySlot(query.group_by));
  const orderBy = takesRootOrder
    ? levelOrderBy(forms.form(type), authoredOrderBy, limit)
    : authoredOrderBy;

  const resolved = {
    ...omit(
      query,
      'settings',
      'resolution',
      'timerange',
      'select',
      'group_by',
      'limit',
      'order_by',
    ),
    from: lowerFromSlot(query.from, nested, dialect, build),
    // Re-lower the join target's `from` (a nested query becomes a nested
    // level); the `omit` spread above carried the unresolved key, this
    // overrides it in place. No-op when there is no join.
    ...mapJoinFrom(query, (from) => lowerFromSlot(from, nested, dialect, build)),
    with: withClause,
    // Only carry a clause when present, so a clause-less query doesn't pick up
    // a phantom `undefined` key.
    ...(select !== undefined ? { select } : {}),
    ...(groupBy !== undefined ? { group_by: groupBy } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(orderBy !== undefined ? { order_by: orderBy } : {}),
  } as NodeStructuredSelect;
  return { node: authoredStructuredQueryToNode(prependMissingGroupByDimensions(resolved), build) };
}

/**
 * Authored SQL as the parse of the statement that `build` returns for its
 * text. Text that binds parameters stays a statement leaf, which the compiler
 * parses with its bindings.
 */
function authoredText(
  query: QueryFragment,
  parser: QueryParser,
  build: QueryBuilder,
): { node: QueryNode; authored: string } {
  const text = levelText(query);
  return {
    node:
      typeof text === 'string'
        ? build.syntax.statement(text).parseStatement(parser.context)
        : build.layer.uncached.syntax.statement(query),
    authored: toFragmentObject(query).sql,
  };
}

/**
 * Value-position expressions are substituted to concrete values before
 * the level is lowered, so a `select` reaching here must be a
 * literal `QuerySelectClause` — a string, an `alias -> expression` map, or an
 * array of those — or a pre-built {@link QueryExpressionNode} (a block that
 * composed its select structurally). Never a top-level expression: an
 * unresolved one is an internal invariant failure.
 */
function resolveSelectSlot(
  select: unknown,
): DynamicQuerySelectClause<never, QueryExpressionNode> | undefined {
  if (select === undefined) {
    return undefined;
  }
  if (isExpression(select)) {
    throw new UnresolvedValueExpressionError('select');
  }
  return select as DynamicQuerySelectClause<never, QueryExpressionNode>;
}

/** As {@link resolveSelectSlot}, for `group_by`. */
function resolveGroupBySlot(
  groupBy: unknown,
): DynamicQueryGroupByClause<never, QueryExpressionNode> | undefined {
  if (groupBy === undefined) {
    return undefined;
  }
  if (isExpression(groupBy)) {
    throw new UnresolvedValueExpressionError('group_by');
  }
  return groupBy as DynamicQueryGroupByClause<never, QueryExpressionNode>;
}

/**
 * As {@link resolveSelectSlot}, for `resolution`. `StructuredTimeseriesQueryNode`
 * rejects `'none'` on `@expr/timeseries_query`.
 */
export function resolveResolutionSlot(resolution: unknown): ResolutionOrNone | undefined {
  if (resolution === undefined) {
    return undefined;
  }
  if (isExpression(resolution)) {
    throw new UnresolvedValueExpressionError('resolution');
  }
  return resolution as ResolutionOrNone;
}

/** As {@link resolveSelectSlot}, for `timerange.transform`. */
export function resolveTransformSlot(transform: unknown): TimerangeTransform | undefined {
  if (transform === undefined) {
    return undefined;
  }
  if (isExpression(transform)) {
    throw new UnresolvedValueExpressionError('timerange.transform');
  }
  return transform as TimerangeTransform;
}

/**
 * Resolve a `timerange` bound to absolute unix milliseconds. Expressions
 * are substituted before the level is lowered (an unresolved one
 * is an invariant failure); a `number` is already absolute; a
 * {@link TimeBound} (date-math/ISO string or `{ value, unit }` interval)
 * resolves against `now`.
 */
export function resolveBoundSlot(bound: unknown, now: number): number {
  if (isExpression(bound)) {
    throw new UnresolvedValueExpressionError('timerange');
  }
  if (typeof bound === 'number') {
    return bound;
  }
  return resolveTimeBound(bound as TimeBound, now);
}

/** As {@link resolveSelectSlot}, for `limit`. */
function resolveLimitSlot(
  limit: QueryLimitClause | AbstractExpression | undefined,
): QueryLimitClause | undefined {
  if (limit === undefined) {
    return undefined;
  }
  if (isExpression(limit)) {
    throw new UnresolvedValueExpressionError('limit');
  }
  return limit;
}

/** As {@link resolveSelectSlot}, for `order_by`. */
function resolveOrderBySlot(
  orderBy: DynamicQueryOrderByClause<QueryExpressionNode> | AbstractExpression | undefined,
): DynamicQueryOrderByClause<QueryExpressionNode> | undefined {
  if (orderBy === undefined) {
    return undefined;
  }
  if (isExpression(orderBy)) {
    throw new UnresolvedValueExpressionError('order_by');
  }
  return orderBy;
}

/**
 * A `union_all` arm as {@link lowerFromSlot} lowers a `from:`. A text arm
 * lowered to its parse is the relation of a `SELECT *`, as the raw text it
 * was authored as is, so the statement prints as it did before the parse.
 */
function lowerArm(
  arm: unknown,
  nested: LowerNested,
  build: QueryBuilder,
  dialect: QueryDialect,
): NodeStructuredSelect['from'] {
  const lowered = lowerFromSlot(arm, nested, dialect, build);
  if (
    !isTaggedQuery(arm) ||
    levelText(fromExternalVariant(taggedToQueryExpr(arm)).value) === undefined ||
    (lowered as QueryNode).kind === 'syntax'
  ) {
    return lowered;
  }
  return authoredStructuredQueryToNode({ from: lowered as QueryTableNode }, build);
}

/**
 * A `from:` slot: a tagged query lowers to a nested level, and a table name or
 * table function call is spliced as written. Throws
 * `TableExpressionTextError` for other text. A query expression in `from:` is
 * lifted to an external table by `walkQueryExpressions` before this runs, so
 * an expression surviving here is an internal invariant failure.
 */
function lowerFromSlot(
  from: unknown,
  nested: LowerNested,
  dialect: QueryDialect,
  build: QueryBuilder,
): NodeStructuredSelect['from'] {
  if (isTaggedQuery(from)) {
    return nested(from) as NodeStructuredSelect['from'];
  }
  if (isExpression(from)) {
    throw new UnresolvedInlineFromError(from);
  }
  if (typeof from === 'string') {
    tableExpressionTextKind(from, dialect, build);
  }
  return from as NodeStructuredSelect['from'];
}

/**
 * Same tagged-query-or-fragment routing as {@link lowerFromSlot}, for CTE
 * bodies. A CTE compiles to a SQL fragment inside a `WITH <name> AS (...)`,
 * so only a tagged query (a sub-query) or a plain fragment is meaningful. A
 * query *expression* CTE was lifted to an external table (bound under the CTE
 * name) upstream; any other `@expr/*` expression surviving here has no
 * runtime mapping and is surfaced as a structured error rather than crashing
 * the SQL compiler.
 */
function lowerCTESlot(cte: unknown, nested: LowerNested): QueryFragment | QueryTableNode {
  if (isTaggedQuery(cte)) {
    // A level lowers to a select, set operation, or raw node, each a table node.
    return nested(cte) as QueryTableNode;
  }
  if (isExpression(cte)) {
    throw new UnsupportedCTEExpressionError(cte);
  }
  return cte as QueryFragment;
}

/** Copy the root's settings into the statement's, normalizing the active dialect's values. */
export function normalizeSettings(
  target: QuerySettings,
  authored: QuerySettings,
  activeDialect: QueryDialect,
): void {
  for (const dialect of ['clickhouse', 'duckdb', 'doris', 'generic'] as const) {
    const settings = authored[dialect];
    if (settings === undefined) {
      continue;
    }
    const effective = (target[dialect] ??= {});
    for (const [name, authoredValue] of Object.entries(settings)) {
      effective[name] =
        dialect === activeDialect.name
          ? activeDialect.normalizeQuerySetting(name, authoredValue)
          : authoredValue;
    }
  }
}
