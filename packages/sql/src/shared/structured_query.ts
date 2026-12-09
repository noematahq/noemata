import type { JSONSchemaType, Schema } from '@noemata/tinyschema';
import { mutuallyExclusive, ts } from '@noemata/tinyschema';
import { dbDocument } from './sql_document.ts';
import type {
  Query,
  QueryFragmentText,
  QueryFragment,
  QueryValueExpression,
} from './query_fragment.ts';
import {
  isQueryFragment,
  queryFragmentSchema,
  queryFragmentTextSchema,
  querySchema,
  queryValueExpressionSchema,
} from './query_fragment.ts';

/** A result column: a value expression with an optional `AS` alias, e.g. `count() AS total`. */
type QueryResultColumn = QueryValueExpression;

/**
 * A value expression's text form, e.g. `toUnixTimestamp(Timestamp)`. Always
 * SQL — there is no `{ identifier }` alternative in a slot typed this way.
 *
 * TODO(value-expression): widen the slots that hold a bare column name to the
 * full {@link QueryValueExpression}, so they can spell one too. A plot channel,
 * a paired query's select, and a view scalar all name a
 * column and all take text only, so a dotted name in any of them rides on
 * ClickHouse resolving the whole compound — which holds against a table CTE but
 * not a top-level CSE. Each is a block/view schema of its own, hence not here.
 * A paired query's select also needs the `as` form when it widens: its object
 * entries read as an alias map today only because its values are text-only.
 */
export type QueryValueExpressionText = QueryFragmentText;

export const queryValueExpressionTextSchema = ts.exact<QueryValueExpressionText>()(
  dbDocument.def('QueryValueExpressionText', queryFragmentTextSchema),
);

/**
 * A table-function call. Each argument is a value expression or another
 * call. Write a table argument as a value expression; for example,
 * `system.query_log` is an identifier path.
 */
export type QueryTableFunction = {
  table_function: { name: string; arguments: QueryTableFunctionArgument[] };
};

/** An argument of a {@link QueryTableFunction}: a value expression or a nested call. */
export type QueryTableFunctionArgument = QueryValueExpression | QueryTableFunction;

export const queryTableFunctionSchema: Schema<QueryTableFunction> = ts.exact<QueryTableFunction>()(
  dbDocument.def(
    'QueryTableFunction',
    ts.object(
      {
        table_function: ts.object(
          {
            name: ts.string({
              pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
              description: 'The table function name, such as `merge` or `clusterAllReplicas`.',
            }),
            arguments: ts.array(
              ts.oneOf([
                queryValueExpressionSchema,
                ts.lazy((): Schema<QueryTableFunction> => queryTableFunctionSchema),
              ]),
              {
                description:
                  "The arguments: value expressions, such as `system.query_log` or `'^query_log$'`, or nested calls.",
              },
            ),
          },
          { required: ['name', 'arguments'], additionalProperties: false },
        ),
      },
      { required: ['table_function'], additionalProperties: false },
    ),
  ),
);

/** Whether `value` is a {@link QueryTableFunction}. */
export function isQueryTableFunction(value: unknown): value is QueryTableFunction {
  return (
    typeof value === 'object' &&
    value !== null &&
    'table_function' in value &&
    typeof value.table_function === 'object'
  );
}

/**
 * A table expression: a table name, or a table function call as text or as
 * `{ table_function }`, e.g. `otel_traces` or
 * `merge('system', '^query_log$')`. Nested queries in `from:` positions are
 * handled at the `DynamicStructuredQuery` level (which splices its
 * `TQueryRef` slot into the union alongside `QueryTableExpression`), not here.
 */
export type QueryTableExpression = QueryTableExpressionText | QueryTableFunction;

/** The text form of a table expression: a table name or a table function call. */
export type QueryTableExpressionText = QueryFragmentText;

export const queryTableExpressionSchema = ts.exact<QueryTableExpression>()(
  dbDocument.def(
    'QueryTableExpression',
    ts.oneOf([queryFragmentTextSchema, queryTableFunctionSchema]),
  ),
);

export const queryTableExpressionTextSchema = ts.exact<QueryTableExpressionText>()(
  dbDocument.def('QueryTableExpressionText', queryFragmentTextSchema),
);

/** A predicate supplied as SQL text without fragment parameters. */
export const queryWhereExpressionTextSchema = dbDocument.def(
  'QueryWhereExpressionText',
  queryFragmentTextSchema,
);

/** One grouping expression. */
export const queryGroupByExpressionSchema = dbDocument.def(
  'QueryGroupByExpression',
  queryValueExpressionSchema,
);

/** One ordering expression, without its direction. */
export const queryOrderByExpressionSchema = dbDocument.def(
  'QueryOrderByExpression',
  queryValueExpressionSchema,
);

/** A WHERE-clause predicate, e.g. `ServiceName = {service:String}`. */
export type QueryWhereExpression = QueryFragment;

export const queryWhereExpressionSchema = ts.exact<QueryWhereExpression>()(
  dbDocument.def('QueryWhereExpression', queryFragmentSchema),
);

export const queryResultColumnSchema = ts.exact<QueryResultColumn>()(
  dbDocument.def('QueryResultColumn', queryValueExpressionSchema),
);

/**
 * The contents of an `OVER (…)` clause: the optional `PARTITION BY`
 * expression(s) and `ORDER BY`. No frame clause (`ROWS`/`RANGE BETWEEN`)
 * yet — the default frame (unbounded preceding → current row) is exactly
 * what a cumulative aggregate wants. The OVER mechanics are SQL-standard and
 * portable across the supported analytical dialects.
 */
export type QueryWindowSpec = {
  partition_by?: QueryValueExpression | QueryValueExpression[];
  order_by?: QueryOrderByClause;
};

const queryWindowSpecSchema = ts.exact<QueryWindowSpec>()(
  dbDocument.def(
    'QueryWindowSpec',
    ts.object(
      {
        partition_by: ts.oneOf([queryValueExpressionSchema, ts.array(queryValueExpressionSchema)]),
        order_by: ts.lazy(() => queryOrderByClauseSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * A windowed select value — `[<expr>, { over }]` — rendered as
 * `<expr> OVER (PARTITION BY … ORDER BY …)`. A fixed two-tuple (expression,
 * then a modifier object) rather than `{ expr, over }`: every key then stays
 * real SQL vocabulary (`over`, `partition_by`, `order_by`) with no invented
 * `expr` meta-key sitting among them. The modifier object is left open for
 * future per-column modifiers.
 */
type QueryWindowedSelectValue = [QueryValueExpression, { over: QueryWindowSpec }];

const queryWindowedSelectValueSchema = ts.exact<QueryWindowedSelectValue>()(
  dbDocument.def(
    'QueryWindowedSelectValue',
    ts.tuple([
      queryValueExpressionSchema,
      ts.robject({ over: queryWindowSpecSchema }, { additionalProperties: false }),
    ]),
  ),
);

/**
 * A "label of the current grouping set" placeholder — recognised in a SELECT
 * position on a `group_by: { grouping_sets: … }` query and lowered to a
 * `CASE GROUPING(<union>) WHEN … THEN <label>` expression whose branches map
 * each set's bitmask to its label (map key, or positional index as a string).
 *
 * Shape-checked, not text-sniffed: `{ grouping: {} }` is a distinct authored
 * form alongside `{ identifier: 'x' }` and `{ sql: '…' }`. `GROUPING(<col>)`
 * as authored SQL text stays literal SQL — ClickHouse's bitmask function.
 */
export type QueryGroupingLabel = { grouping: {} };

const queryGroupingLabelSchema = ts.exact<QueryGroupingLabel>()(
  dbDocument.def(
    'QueryGroupingLabel',
    ts.robject(
      { grouping: ts.robject({}, { additionalProperties: false }) },
      { additionalProperties: false },
    ),
  ),
);

/** Whether a select value is the {@link QueryGroupingLabel} placeholder. */
export function isQueryGroupingLabel(value: unknown): value is QueryGroupingLabel {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as { grouping?: unknown };
  return (
    typeof record.grouping === 'object' &&
    record.grouping !== null &&
    !Array.isArray(record.grouping) &&
    Object.keys(record.grouping).length === 0 &&
    Object.keys(record).length === 1
  );
}

/**
 * A select value: a value expression, a windowed tuple, or the grouping-label
 * placeholder. The placeholder is admitted here (and in {@link QuerySelectItem})
 * so it can sit both bare in a select list and inside an `as` alias map — but
 * not in group_by / order_by / where positions, where it would be meaningless.
 */
type QuerySelectValue = QueryValueExpression | QueryWindowedSelectValue | QueryGroupingLabel;

export const querySelectValueSchema = ts.exact<QuerySelectValue>()(
  dbDocument.def(
    'QuerySelectValue',
    ts.oneOf([
      queryValueExpressionSchema,
      queryWindowedSelectValueSchema,
      queryGroupingLabelSchema,
    ]),
  ),
);

/**
 * The aliased select form: `{ as: { <name>: <value> } }`, one entry per output
 * column. The alias map sits behind `as` so a bare object in a select item is
 * unambiguously a value expression — without it, `{ identifier: 'x' }` reads
 * both as the name `x` and as aliasing `x` to the output name `identifier`,
 * which reserved those keys as alias names and forced an inexact `anyOf`.
 */
export type DynamicQueryAliasMap<TValue, TNode> = {
  as: Record<string, DynamicQuerySelectValue<TValue, TNode>>;
};

type QueryAliasMap = DynamicQueryAliasMap<never, never>;

/** The `{ as: … }` shape over a given value schema, shared by the static and widened forms. */
function aliasMapSchema<TValue>(
  valueSchema: Schema<TValue>,
): Schema<{ as: Record<string, TValue> }> {
  return ts.robject(
    { as: ts.object({}, { additionalProperties: valueSchema, minProperties: 1 }) },
    { additionalProperties: false },
  );
}

const queryAliasMapSchema = ts.exact<QueryAliasMap>()(
  dbDocument.def('QueryAliasMap', aliasMapSchema(querySelectValueSchema)),
);

/**
 * Whether a select item is the aliased form. The only reader of the `as` shape
 * — every pass that asks "which output names does this item declare?" narrows
 * through it, so the shape is stated once.
 */
export function isQueryAliasMap<TValue, TNode>(
  item: DynamicQuerySelectItem<TValue, TNode> | unknown,
): item is DynamicQueryAliasMap<TValue, TNode> {
  return (
    typeof item === 'object' &&
    item !== null &&
    !Array.isArray(item) &&
    'as' in item &&
    typeof item.as === 'object' &&
    item.as !== null
  );
}

export type QuerySelectItem = QueryAliasMap | QueryResultColumn | QueryGroupingLabel;

/**
 * Exclusive: `{ as: … }` is the aliased form, `{ grouping: {} }` is the
 * grouping-label placeholder, and every other object is a value expression —
 * so no key is reserved as an alias and no branch double-matches.
 */
const querySelectItemSchema = ts.exact<QuerySelectItem>()(
  dbDocument.def(
    'QuerySelectItem',
    ts.oneOf([queryAliasMapSchema, queryResultColumnSchema, queryGroupingLabelSchema]),
  ),
);

/**
 * `<expression> AS <alias>` as a select item. Reach for it wherever the alias
 * comes from data (a view scalar's name, a paired query's output name) rather
 * than from an author who could pick another. One call is one output column;
 * an item naming several writes the `{ as: … }` map directly. The type
 * parameters are never inferred from `expression`: a text or `{ identifier }`
 * value yields the plain {@link QueryAliasMap}, and a widened value names
 * its parameters explicitly, so the item's type does not depend on how
 * TypeScript relates the widened unions.
 */
export function aliasedSelectItem<TValue = never, TNode = never>(
  alias: string,
  expression: DynamicQuerySelectValue<NoInfer<TValue>, NoInfer<TNode>>,
): DynamicQueryAliasMap<TValue, TNode> {
  return { as: { [alias]: expression } };
}

export type QuerySelectClause = QuerySelectItem | QuerySelectItem[];

export const querySelectClauseSchema = ts.exact<QuerySelectClause>()(
  dbDocument.def(
    'QuerySelectClause',
    ts.oneOf([querySelectItemSchema, ts.array(querySelectItemSchema)]),
  ),
);

/**
 * `QuerySelectClause` widened at every position a value may appear — the whole
 * clause, a single item, or an alias-map's value — by two types:
 *
 * - `TValue` is an `@expr/*` value resolved to its present value before the
 *   query compiles. Driving one named column from state
 *   (`{ as: { Metric: <expression> } }`) needs the value position, not just the
 *   clause, so it threads all the way down.
 * - `TNode` is a pre-built {@link QueryExpressionNode}, for a caller that
 *   composes an expression structurally instead of as SQL text. No schema binds
 *   `TNode`, so only internal callers can spell one.
 *
 * `DynamicQuerySelectClause<never, never>` collapses back to
 * {@link QuerySelectClause}, so the plain static query is unchanged.
 */
export type DynamicQuerySelectValue<TValue, TNode> = QuerySelectValue | TValue | TNode;
export type DynamicQuerySelectItem<TValue, TNode> =
  DynamicQueryAliasMap<TValue, TNode> | QueryResultColumn | QueryGroupingLabel | TValue | TNode;
export type DynamicQuerySelectClause<TValue, TNode> =
  DynamicQuerySelectItem<TValue, TNode> | Array<DynamicQuerySelectItem<TValue, TNode>> | TValue;

/**
 * A `GROUPING SETS` group-by clause. Two authored forms:
 *
 * - Positional: `[[<dim>, …], []]` — each set is an array of value expressions;
 *   `[]` is the grand-total set. A downstream `GROUPING()` sentinel yields the
 *   set's zero-based index as a string.
 * - Map: `{ <name>: [<dim>, …], … }` — each set is named by an author-picked
 *   key. `GROUPING()` yields the key. Insertion order sets the bitmask order,
 *   which is invisible to authors but stable across compiles.
 *
 * The two forms are exclusive at the JSON level (array vs. object) so a schema
 * `oneOf` distinguishes them without ambiguity. A set cannot be shared between
 * both — pick one form per query.
 */
type QueryGroupingSetsForm<TItem = QueryValueExpression> = TItem[][] | Record<string, TItem[]>;

/** The `grouping_sets` object placed in `group_by`. */
export type QueryGroupingSetsClause<TItem = QueryValueExpression> = {
  grouping_sets: QueryGroupingSetsForm<TItem>;
};

/**
 * The flat form of `group_by`: one dimension, or a list of them. Everything a
 * detection identity, a paired-query per-window body, or any other caller that
 * needs a plain dimension list can spell — no `grouping_sets`.
 */
export type QueryFlatGroupByClause = QueryValueExpression | QueryValueExpression[];

export type QueryGroupByClause = QueryFlatGroupByClause | QueryGroupingSetsClause;

/** Whether a `group_by` value is the `grouping_sets` object form. */
export function isQueryGroupingSetsClause<TItem>(
  clause: unknown,
): clause is QueryGroupingSetsClause<TItem> {
  return (
    typeof clause === 'object' &&
    clause !== null &&
    !Array.isArray(clause) &&
    'grouping_sets' in clause
  );
}

/** The set entries of a grouping-sets clause as `[key, dimensions]` pairs in author order. */
export function queryGroupingSetsEntries<TItem>(
  clause: QueryGroupingSetsClause<TItem>,
): Array<[string, TItem[]]> {
  const form = clause.grouping_sets;
  if (Array.isArray(form)) {
    return form.map((dims, index) => [String(index), dims]);
  }
  return Object.entries(form);
}

function groupingSetsFormSchema<TItem>(
  itemSchema: Schema<TItem>,
): Schema<QueryGroupingSetsForm<TItem>> {
  const set = ts.array(itemSchema);
  return ts.oneOf<Array<Schema<QueryGroupingSetsForm<TItem>>>>([
    ts.array(set) as Schema<QueryGroupingSetsForm<TItem>>,
    ts.object({}, { additionalProperties: set }) as Schema<QueryGroupingSetsForm<TItem>>,
  ]);
}

function groupingSetsClauseSchema<TItem>(
  itemSchema: Schema<TItem>,
): Schema<QueryGroupingSetsClause<TItem>> {
  return ts.robject(
    { grouping_sets: groupingSetsFormSchema(itemSchema) },
    { additionalProperties: false },
  ) as Schema<QueryGroupingSetsClause<TItem>>;
}

const queryGroupingSetsClauseSchema = ts.exact<QueryGroupingSetsClause>()(
  dbDocument.def('QueryGroupingSetsClause', groupingSetsClauseSchema(queryGroupByExpressionSchema)),
);

/**
 * The flat-form `group_by` schema — the shape a detection identity or any
 * caller that names dimensions plainly wants, without opening up
 * `grouping_sets`. `queryGroupByClauseSchema` is the widest form, which also
 * admits `grouping_sets`.
 */
export const queryFlatGroupByClauseSchema = ts.exact<QueryFlatGroupByClause>()(
  dbDocument.def(
    'QueryFlatGroupByClause',
    ts.oneOf([queryGroupByExpressionSchema, ts.array(queryGroupByExpressionSchema)]),
  ),
);

const queryGroupByClauseSchema = ts.exact<QueryGroupByClause>()(
  dbDocument.def(
    'QueryGroupByClause',
    ts.oneOf([
      queryGroupByExpressionSchema,
      ts.array(queryGroupByExpressionSchema),
      queryGroupingSetsClauseSchema,
    ]),
  ),
);

/**
 * `QueryGroupByClause` widened by `TValue` and `TNode` (see
 * {@link DynamicQuerySelectValue}) at every position a value may appear — the
 * whole clause, a single dimension within the list, and a single dimension
 * within one grouping set. The per-item position is the one that matters in
 * practice: a breakdown control varies *one* dimension while the rest stay
 * fixed (`group_by: ['ServiceName', <expression>]`), which a whole-clause
 * expression can only express by restating every sibling.
 * `DynamicQueryGroupByClause<never, never>` collapses back to
 * {@link QueryGroupByClause}.
 */
export type DynamicQueryGroupByItem<TValue, TNode> = QueryValueExpression | TValue | TNode;
export type DynamicQueryGroupByClause<TValue, TNode> =
  | DynamicQueryGroupByItem<TValue, TNode>
  | Array<DynamicQueryGroupByItem<TValue, TNode>>
  | QueryGroupingSetsClause<DynamicQueryGroupByItem<TValue, TNode>>;

/**
 * A sort direction as an external variant, so it can attach to something other
 * than a name. Left open for NULLS ordering, which neither this nor the `by`
 * map's terse `'ASC'` / `'DESC'` spells yet.
 */
type QueryOrderDirection = { asc: {} } | { desc: {} };

const queryOrderDirectionSchema = ts.exact<QueryOrderDirection>()(
  dbDocument.def(
    'QueryOrderDirection',
    ts.oneOf([
      ts.robject({ asc: ts.robject({}, { additionalProperties: false }) }),
      ts.robject({ desc: ts.robject({}, { additionalProperties: false }) }),
    ]),
  ),
);

/**
 * `[<expression>, { desc: {} }]` — sort by a value **expression** in a stated
 * direction, e.g. `['count()', { desc: {} }]`.
 *
 * The dict form cannot express this: its key is a *name*, compiled as a quoted
 * identifier, so it only reaches a column the select actually produced. An
 * unaliased aggregate has none. A fixed two-tuple (value, then a modifier
 * object) for the same reason {@link QueryWindowedSelectValue} is one — every
 * key stays real SQL vocabulary with no invented `expr` meta-key beside it.
 */
export type QueryOrderByValue = [QueryValueExpression, QueryOrderDirection];

export const queryOrderByValueSchema = ts.exact<QueryOrderByValue>()(
  dbDocument.def(
    'QueryOrderByValue',
    ts.tuple([queryOrderByExpressionSchema, queryOrderDirectionSchema]),
  ),
);

/**
 * `{ by: { <name>: 'DESC' } }` — sort by output-column names, each quoted as an
 * identifier, so it reaches a column SQL text could not spell. A table's header
 * click builds one. The map sits behind `by` for the reason the select alias
 * map sits behind `as` (see {@link DynamicQueryAliasMap}): a bare
 * `{ identifier: 'desc' }` reads both as the name `desc` and as sorting the
 * column `identifier`.
 */
export type QueryOrderByNames = { by: Record<string, 'ASC' | 'DESC' | 'asc' | 'desc'> };

export const queryOrderByNamesSchema = ts.exact<QueryOrderByNames>()(
  dbDocument.def(
    'QueryOrderByNames',
    ts.robject(
      { by: ts.object({}, { additionalProperties: ts.string(['ASC', 'DESC', 'asc', 'desc']) }) },
      { additionalProperties: false },
    ),
  ),
);

/**
 * `ORDER BY ALL` — sort by every projected column, left to right.
 */
export type QueryOrderByAll = { all: {} };

const queryOrderByAllSchema = ts.exact<QueryOrderByAll>()(
  dbDocument.def(
    'QueryOrderByAll',
    ts.robject(
      { all: ts.robject({}, { additionalProperties: false }) },
      { additionalProperties: false },
    ),
  ),
);

export type QueryOrderByClause =
  QueryValueExpression | QueryOrderByValue | QueryOrderByAll | QueryOrderByNames;

/**
 * Exclusive: `{ all: … }` and `{ by: … }` are the two named ORDER BY variants
 * and every other object is a value expression, so no name is reserved and no
 * branch double-matches. Ordering by a column named `ASC` — unreachable while
 * the name map was bare — is spelled `{ by: { ASC: 'DESC' } }`.
 */
export const queryOrderByClauseSchema = ts.exact<QueryOrderByClause>()(
  dbDocument.def(
    'QueryOrderByClause',
    ts.oneOf([
      queryOrderByExpressionSchema,
      queryOrderByValueSchema,
      queryOrderByAllSchema,
      queryOrderByNamesSchema,
    ]),
  ),
);

/**
 * `QueryOrderByClause` widened by `TNode` (see {@link DynamicQuerySelectValue}):
 * a node sorts as the whole clause, or paired with a direction in the tuple.
 */
type DynamicQueryOrderByValue<TNode> = [QueryValueExpression | TNode, QueryOrderDirection];
export type DynamicQueryOrderByClause<TNode> =
  | QueryValueExpression
  | TNode
  | DynamicQueryOrderByValue<TNode>
  | QueryOrderByAll
  | QueryOrderByNames;

export type QueryLimitClause =
  QueryFragment | number | [number, number] | { limit: number; offset: number };

export const queryLimitClauseSchema = ts.exact<QueryLimitClause>()(
  dbDocument.def(
    'QueryLimitClause',
    ts.oneOf([
      queryFragmentSchema,
      ts.number(),
      ts.tuple([ts.number(), ts.number()]),
      ts.robject({ limit: ts.number(), offset: ts.number() }, { additionalProperties: false }),
    ]),
  ),
);

type QueryRef = object;

const queryRefSchema = ts.object({});

/** The slot of a relation position in the join target generics: a table expression or a nested query. */
const queryRelationSlotSchema = ts.oneOf([queryTableExpressionSchema, queryRefSchema]);

/**
 * The SQL-standard join kinds, portable across the supported analytical
 * dialects (ClickHouse, DuckDB, Apache Doris). Each is a top-level key on the
 * structured query — `{ from: 't', left_join: { … } }` — so a query reads like
 * SQL. At most one join key may appear (the schema is an exclusive union).
 * A key holds one target or a list of targets, joined in list order onto the
 * `from` relation; joins of different kinds go in nested levels.
 * Dialect-specific strictness / modifiers (ClickHouse `ANY`/`ALL`/`ASOF`/
 * `GLOBAL`, `ARRAY JOIN`) are intentionally excluded — reach for a raw query
 * fragment when one is needed.
 */
export const QUERY_JOIN_TAGS = [
  'inner_join',
  'left_join',
  'right_join',
  'full_join',
  'cross_join',
] as const;

export type QueryJoinTag = (typeof QUERY_JOIN_TAGS)[number];

/**
 * The relation joined in by a conditional join (`inner`/`left`/`right`/`full`):
 * a table expression or a nested query — exactly like the top-level `from` —
 * aliased by `as` (so the `on` predicate can qualify its columns). The condition
 * is either `on` (a boolean predicate) or `using` (a list of shared columns);
 * supply exactly one.
 *
 * `TNode` widens `on` by a pre-built {@link QueryExpressionNode}, matching the
 * treatment of a top-level `where` (see {@link DynamicStructuredQueryClauses}).
 * No schema binds `TNode`, so only internal callers can compose a join
 * predicate structurally.
 */
export type DynamicQueryJoinTarget<T extends QueryRef | undefined, TNode = never> = {
  from: QueryTableExpression | StructuredQueryOrQueryRef<T>;
  as?: string;
  on?: QueryWhereExpression | TNode;
  using?: string | string[];
};

/** A `cross_join`'s relation: a join target without a condition. */
type DynamicQueryCrossJoinTarget<T extends QueryRef | undefined> = {
  from: QueryTableExpression | StructuredQueryOrQueryRef<T>;
  as?: string;
};

/** Either join-target shape (conditional or `cross_join`). */
export type AnyDynamicQueryJoinTarget<T extends QueryRef | undefined, TNode = never> =
  DynamicQueryJoinTarget<T, TNode> | DynamicQueryCrossJoinTarget<T>;

/** A join key's value: one target, or a non-empty list joined in order. */
export type QueryJoinTargets<V> = V | [V, ...V[]];

/**
 * The targets of a join key's value, with the path segment that locates each
 * one under the key: `''` for a single target, its index in a list.
 */
export function joinTargetEntries<V>(
  targets: QueryJoinTargets<V>,
): Array<{ target: V; segment: string }> {
  return Array.isArray(targets)
    ? targets.map((target, index) => ({ target, segment: String(index) }))
    : [{ target: targets, segment: '' }];
}

/** One join key set, with the sibling keys forbidden, so at most one is present. */
type OnlyJoinKey<K extends QueryJoinTag, V> = { [P in K]: QueryJoinTargets<V> } & {
  [P in Exclude<QueryJoinTag, K>]?: never;
};

/**
 * The join keys hoisted onto a structured query. The type is an exclusive union
 * — the first member is the join-less query; each other member sets exactly one
 * key and forbids the rest — so a query reads like SQL (`{ from, left_join: … }`)
 * while admitting only a single join.
 */
export type DynamicQueryJoinFields<T extends QueryRef | undefined, TNode = never> =
  | { [P in QueryJoinTag]?: never }
  | OnlyJoinKey<'inner_join', DynamicQueryJoinTarget<T, TNode>>
  | OnlyJoinKey<'left_join', DynamicQueryJoinTarget<T, TNode>>
  | OnlyJoinKey<'right_join', DynamicQueryJoinTarget<T, TNode>>
  | OnlyJoinKey<'full_join', DynamicQueryJoinTarget<T, TNode>>
  | OnlyJoinKey<'cross_join', DynamicQueryCrossJoinTarget<T>>;

/**
 * Returns each join target in order, with join keys in tag order. The schema
 * allows one join key; callers reject inputs that contain several keys.
 */
export function structuredQueryJoins<T extends QueryRef | undefined, TNode = never>(
  query: Partial<Record<QueryJoinTag, QueryJoinTargets<AnyDynamicQueryJoinTarget<T, TNode>>>>,
): Array<{ tag: QueryJoinTag; target: AnyDynamicQueryJoinTarget<T, TNode> }> {
  return QUERY_JOIN_TAGS.flatMap((tag) => {
    const targets = query[tag];
    if (targets === undefined) {
      return [];
    }
    return joinTargetEntries(targets).map(({ target }) => ({ tag, target }));
  });
}

/**
 * Rebuild a structured query's join key (if any) with each target's `from`
 * mapped through `mapFrom`, leaving `as` / `on` / `using` untouched. A list of
 * targets stays a list.
 * Returns `{}` (the join-less variant) when there is no join, so the result can
 * be spread into a rebuilt query in place. The key is preserved (`left_join`
 * stays `left_join`). The map may change the query-ref slot type (`TIn` →
 * `TOut`) — e.g. resolving a nested query expression to an instruction, or a
 * compiled instruction to a node.
 */
export function mapJoinFrom<
  TIn extends QueryRef | undefined,
  TOut extends QueryRef | undefined,
  TNodeIn = never,
  TNodeOut = never,
>(
  joins: Partial<Record<QueryJoinTag, QueryJoinTargets<AnyDynamicQueryJoinTarget<TIn, TNodeIn>>>>,
  mapFrom: (
    from: AnyDynamicQueryJoinTarget<TIn, TNodeIn>['from'],
  ) => AnyDynamicQueryJoinTarget<TOut, TNodeOut>['from'],
): DynamicQueryJoinFields<TOut, TNodeOut> {
  const tag = QUERY_JOIN_TAGS.find((candidate) => joins[candidate] !== undefined);
  if (tag === undefined) {
    return {};
  }
  const targets = joins[tag]!;
  const map = (target: AnyDynamicQueryJoinTarget<TIn, TNodeIn>) => ({
    ...target,
    from: mapFrom(target.from),
  });
  // Computed key rebuilds the variant of `tag`, a valid join key.
  return {
    [tag]: Array.isArray(targets) ? targets.map(map) : map(targets),
  } as DynamicQueryJoinFields<TOut, TNodeOut>;
}

/**
 * `query` with every `from` slot mapped through `mapFrom`: its own, its join
 * target's, each structured `with` CTE, and each arm of a union level. For
 * the definition of a `with` CTE, `mapFrom` also receives the name of the
 * CTE as `cte`; `cte` is `undefined` for every other slot. The clauses are
 * kept as they are.
 */
export function mapStructuredQueryFroms<TIn extends QueryRef, TOut extends QueryRef, TNode = never>(
  query: DynamicStructuredQuery<TIn, never, TNode>,
  mapFrom: (
    from: QueryTableExpression | TIn,
    cte: string | undefined,
  ) => QueryTableExpression | TOut,
): DynamicStructuredQuery<TOut, never, TNode> {
  // `StructuredQueryOrQueryRef<T>` resolves to `T` for the object refs this
  // helper takes, which the conditional type cannot state for a type parameter.
  const map = mapFrom as (
    from: AnyDynamicQueryJoinTarget<TIn, TNode>['from'],
    cte: string | undefined,
  ) => AnyDynamicQueryJoinTarget<TOut, TNode>['from'];
  const mapOwn = (from: AnyDynamicQueryJoinTarget<TIn, TNode>['from']) => map(from, undefined);
  const { with: withClause, ...rest } = query;
  const mappedWith =
    withClause !== undefined
      ? {
          with: Object.fromEntries(
            Object.entries(withClause).map(([name, entry]) => [
              name,
              'cte' in entry && !isQueryFragment(entry.cte)
                ? { ...entry, cte: map(entry.cte, name) }
                : entry,
            ]),
          ),
        }
      : {};
  if (isStructuredUnion(query)) {
    return {
      ...rest,
      union_all: query.union_all.map(mapOwn),
      ...mappedWith,
    } as DynamicStructuredQuery<TOut, never, TNode>;
  }
  return {
    ...rest,
    from: mapOwn(query.from),
    ...mapJoinFrom<TIn, TOut, TNode, TNode>(query, mapOwn),
    ...mappedWith,
  } as DynamicStructuredQuery<TOut, never, TNode>;
}

/**
 * Every `from` slot a level holds, in authoring order: its own `from` or union
 * arms, its join target's `from`, and each structured `with` CTE.
 */
export function structuredQueryFroms<T extends QueryRef | undefined, TValue, TNode>(
  query: DynamicStructuredQuery<T, TValue, TNode>,
): Array<QueryTableExpression | StructuredQueryOrQueryRef<T>> {
  const own = isStructuredUnion(query)
    ? query.union_all
    : [query.from, ...structuredQueryJoins(query).map((join) => join.target.from)];
  return [
    ...own,
    ...Object.values(query.with ?? {}).flatMap((entry) =>
      'cte' in entry && !isQueryFragment(entry.cte) ? [entry.cte] : [],
    ),
  ];
}

/**
 * The schema for a conditional join target (`inner`/`left`/`right`/`full`):
 * `from` (a relation position), an `as` alias, and one of `on` / `using`.
 * Closed, so a typo'd key is rejected.
 */
const queryJoinTargetSchema = ts.generic(
  'QueryJoinTarget',
  { relation: queryRelationSlotSchema },
  ({ relation }) =>
    ts.object(
      {
        from: relation,
        as: ts.string(),
        on: queryWhereExpressionSchema,
        using: ts.oneOf([ts.string(), ts.array(ts.string())]),
      },
      { required: ['from'], additionalProperties: false },
    ),
);

/** A join key's schema: one `target`, or a non-empty list of them. */
function joinTargetsSchema<T>(target: Schema<T>) {
  return ts.oneOf([target, ts.array(target, { minItems: 1 })]);
}

/** The schema for a `cross_join` target: a join target without a condition. */
const queryCrossJoinTargetSchema = ts.generic(
  'QueryCrossJoinTarget',
  { relation: queryRelationSlotSchema },
  ({ relation }) =>
    ts.object(
      { from: relation, as: ts.string() },
      { required: ['from'], additionalProperties: false },
    ),
);

/**
 * A WITH-clause entry that defines a common table expression: a named
 * subquery, either raw SQL or a nested `StructuredQuery` (compiled
 * recursively by the SQL compiler). `materialized: true` declares it
 * `<name> AS MATERIALIZED (…)`.
 */
type DynamicQueryCTE<TQueryRef extends QueryRef | undefined = undefined> = {
  cte: Query | StructuredQueryOrQueryRef<TQueryRef>;
  materialized?: true;
};

/**
 * A CTE entry with the recursive query schema applied only to its body.
 */
const queryCTESchema = ts.generic('QueryCTE', { query: queryRefSchema }, (slots) =>
  ts.object(
    {
      cte: ts.oneOf([ts.lazy(() => querySchema), slots.query]),
      materialized: ts.boolean({ const: true }),
    },
    { required: ['cte'], additionalProperties: false },
  ),
);

/**
 * A WITH-clause entry that defines a common scalar expression: a named
 * scalar bound at the top of the query (ClickHouse-style `<expr> AS <name>`).
 * It lowers to a {@link QueryCSENode}.
 */
type DynamicQueryCSE<TNode> = { cse: QueryValueExpression | TNode };

type QueryCSE = DynamicQueryCSE<never>;

const queryCSESchema = ts.exact<QueryCSE>()(
  dbDocument.def(
    'QueryCSE',
    ts.robject({ cse: queryValueExpressionSchema }, { additionalProperties: false }),
  ),
);

/**
 * The `with` clause: a record of named CTE/CSE entries. Keys are
 * identifiers (quoted by the compiler). Insertion order is preserved
 * when serialising, so later entries may reference earlier ones.
 */
type DynamicQueryWithClause<T extends QueryRef | undefined, TNode> = Record<
  string,
  DynamicQueryCSE<TNode> | DynamicQueryCTE<T>
>;

/** Named CTE/CSE entries, shared by select and union levels. */
const queryWithClauseSchema = ts.generic('QueryWithClause', { query: queryRefSchema }, (slots) =>
  ts.object({}, { additionalProperties: ts.oneOf([queryCTESchema(slots), queryCSESchema]) }),
);

/**
 * A structured query parameterised over what is allowed in its
 * nested-query positions (`from:` and the `cte` body of `with.*`) and
 * its value positions (`limit`).
 *
 * `T extends QueryRef` (`object`) injects that type as the nested
 * query slot — e.g. frame-side callers bind it to a tagged
 * `AnyQueryExpression` union so nested values must be explicit
 * expressions. With `T = undefined` the nested slot resolves to
 * `StructuredQuery` itself, making the type self-recursive.
 *
 * `TValue` widens the value positions (`select`, `group_by`, `order_by`,
 * `limit`) so callers can place a resolve-to-present-value expression
 * there (frame-side binds it to the `Expression` union). It defaults to
 * `never`, so the plain `StructuredQuery` keeps those positions as
 * literal clauses.
 *
 * `TNode` widens the same positions by a pre-built
 * {@link QueryExpressionNode}, plus `where` and a `with` entry's `cse` body, so
 * internal code can compose an expression structurally instead of as SQL text.
 * `limit` is excluded: its node form is the narrower `QueryRowCount`. No schema
 * binds `TNode`, and it defaults to `never`, so `StructuredQuery` stays exactly
 * what {@link structuredQuerySchema} describes.
 */
type DynamicStructuredQueryClauses<T extends QueryRef | undefined, TValue, TNode> = {
  with?: DynamicQueryWithClause<T, TNode>;
  select?: DynamicQuerySelectClause<TValue, TNode>;
  /**
   * Widened by `TValue` so the predicate itself can be state-driven — a
   * severity toggle, a "only errors" switch. A resolved empty predicate drops
   * the clause, which is how a control spells "no filter"; a join's `on`
   * stays literal against `TValue`, since a join condition is structure rather
   * than a filter. `TNode` widens both this and a join's `on`, so internal
   * callers can compose either predicate structurally
   * (see {@link DynamicQueryJoinTarget}).
   */
  where?: QueryWhereExpression | TValue | TNode;
  group_by?: DynamicQueryGroupByClause<TValue, TNode>;
  order_by?: DynamicQueryOrderByClause<TNode> | TValue;
  limit?: QueryLimitClause | TValue;
};

/**
 * A select level: a `from` with the clauses of a SQL `SELECT`, plus at most
 * one join.
 */
export type DynamicStructuredSelect<
  T extends QueryRef | undefined,
  TValue = never,
  TNode = never,
> = DynamicStructuredQueryClauses<T, TValue, TNode> & {
  from: QueryTableExpression | StructuredQueryOrQueryRef<T>;
  /**
   * Alias for the `from` relation, e.g. `from: 'spans', as: 't'`. The schema
   * accepts it only alongside a join, where the join's `on` qualifies the
   * columns of the `from` relation. A level built in code can alias the
   * `from` of a level without a join.
   */
  as?: string;
} & DynamicQueryJoinFields<T, TNode>;

/**
 * A union level: `UNION ALL` over two or more arms. An arm is what a `from`
 * slot accepts — a table expression or a nested query — and contributes the
 * rows of `SELECT * FROM <arm>`. The level carries what SQL lets follow a set
 * operation: a `with` clause, and an `order_by` and `limit` over the combined
 * rows. Columns match by position, as in SQL; the result takes the first
 * arm's column names.
 */
export type DynamicStructuredUnion<
  T extends QueryRef | undefined,
  TValue = never,
  TNode = never,
> = Pick<DynamicStructuredQueryClauses<T, TValue, TNode>, 'with' | 'order_by' | 'limit'> & {
  union_all: Array<QueryTableExpression | StructuredQueryOrQueryRef<T>>;
};

/** The select-level keys a union level forbids. */
const UNION_EXCLUDED_KEYS = ['from', 'as', 'select', 'where', 'group_by', ...QUERY_JOIN_TAGS];

/** The keys of one level that the other level forbids, so a body is one or the other. */
type LevelExclusivity<K extends string> = { [P in K]?: never };

/** A structured query level: a select level or a union level. */
export type DynamicStructuredQuery<T extends QueryRef | undefined, TValue = never, TNode = never> =
  | (DynamicStructuredSelect<T, TValue, TNode> & LevelExclusivity<'union_all'>)
  | (DynamicStructuredUnion<T, TValue, TNode> &
      LevelExclusivity<'from' | 'as' | 'select' | 'where' | 'group_by' | QueryJoinTag>);

/** Whether a structured query level is a union level. */
export function isStructuredUnion<T extends QueryRef | undefined, TValue, TNode>(
  query: DynamicStructuredQuery<T, TValue, TNode>,
): query is DynamicStructuredUnion<T, TValue, TNode> {
  return 'union_all' in query;
}

/**
 * The operator form of a structured query: every clause of
 * {@link DynamicStructuredSelect} except `from` — the pipeline injects the
 * source relation. `as` aliases that injected relation and stays gated to the
 * join case, exactly as the full form gates the `from` alias. A union level has
 * no operator form, since its arms select their own sources.
 */
export type DynamicStructuredQueryOperator<
  T extends QueryRef | undefined,
  TValue = never,
  TNode = never,
> = DynamicStructuredQueryClauses<T, TValue, TNode> & {
  as?: string;
} & DynamicQueryJoinFields<T, TNode>;

/** Convenience alias: the self-recursive form of `DynamicStructuredQuery`. */
export type StructuredQuery = DynamicStructuredQuery<undefined>;

/** Resolves the nested-query slot: the caller's `T` when set, the recursive `StructuredQuery` otherwise. */
type StructuredQueryOrQueryRef<T extends QueryRef | undefined> = T extends QueryRef
  ? T
  : StructuredQuery;

/**
 * The structured-query object schema, parameterised over its value clauses —
 * `select` / `where` / `group_by` / `order_by` / `limit`, each supplied whole so
 * a caller decides whether it also admits an expression. The nested-query slot
 * (`from:` / `with.<name>.cte` / a join target's `from`) is a generic argument
 * so the schema can be self-recursive; the clauses are plain leaves captured in
 * this closure (no recursion), which also keeps them off the `with` slot
 * binding.
 *
 * Join keys are hoisted to the top level (so a query reads like SQL) but kept
 * mutually exclusive through `joinExclusivity` in an `allOf`. `base` declares — and
 * validates the SHAPE of — every clause and every join target (an
 * `inner_join: {}` / `123` is rejected, not ignored). `joinExclusivity` is a
 * `oneOf` that constrains the COUNT: "no join key" (which also forbids `as`,
 * since the driving alias is only meaningful with a join), or exactly one named
 * key. Two keys match two branches and fail; a join-less `as` matches none. So
 * both a second well-formed join and a malformed second key fail validation
 * offline, not at render. The object is intentionally left open — closing it
 * with `unevaluatedProperties: false` happens one level up, where the query body
 * is combined with its `resolution` / `transform` options (see
 * `createQuerySchema`); doing it here would reject those sibling options.
 *
 * The `query` variant is a `oneOf` of the select level and the union level.
 * The select level requires `from` and forbids `union_all`; the union level
 * requires `union_all` and forbids `from`, `as`, the clauses, and the join keys
 * (`mutuallyExclusive`, which fails at the offending key). `from`, each union
 * arm, and each join target's `from` admit the relation schema of `clauses`.
 * The operator variant is the select level alone.
 */
function structuredQueryObjectSchema(
  clauses: StructuredQueryClauseSchemas,
  variant: 'query' | 'operator' = 'query',
) {
  return ts.generic(
    'StructuredQuery',
    {
      query: queryRefSchema,
    },
    (slots) => {
      // A relation position: `from`, a `union_all` arm, or a join target's `from`.
      const inline = ts.oneOf([queryTableExpressionSchema, slots.query]);
      // A host relation schema admits at least the inline relations.
      const relation = (clauses.relation as typeof inline | undefined) ?? inline;
      const joinTargets = joinTargetsSchema(queryJoinTargetSchema({ relation }));
      const base = ts.object(
        {
          with: queryWithClauseSchema(slots),
          select: clauses.select,
          where: clauses.where,
          // The operator variant has no `from` slot at all — the pipeline
          // injects the source relation; a stray `from` is rejected by the
          // caller's `unevaluatedProperties: false` closing.
          ...(variant === 'query'
            ? {
                from: relation,
              }
            : {}),
          as: ts.string(),
          inner_join: joinTargets,
          left_join: joinTargets,
          right_join: joinTargets,
          full_join: joinTargets,
          cross_join: joinTargetsSchema(queryCrossJoinTargetSchema({ relation })),
          group_by: clauses.groupBy,
          order_by: clauses.orderBy,
          limit: clauses.limit,
        },
        {
          required: variant === 'query' ? ['from'] : [],
        },
      );

      // "At most one join key, and `as` only with a join." Each branch asserts
      // which key is present; the no-join branch matches when none of the join
      // keys — nor `as` — appear. Two join keys (or a stray `as`) then match the
      // wrong number of branches and the `oneOf` rejects them.
      const present = (key: string): JSONSchemaType => ({
        type: 'object',
        properties: {},
        required: [key],
      });
      const joinExclusivity = ts.oneOf([
        ts.raw<unknown>({
          type: 'object',
          properties: {},
          not: { anyOf: [...QUERY_JOIN_TAGS.map(present), present('as')] },
        }),
        ...QUERY_JOIN_TAGS.map((tag) => ts.raw<unknown>(present(tag))),
      ]);

      // AJV loses sibling property annotations when an inactive dependency shares their schema.
      const selectLevel = ts.allOf([
        base,
        ts.object({}, mutuallyExclusive('from', ['union_all'])),
        joinExclusivity,
      ]);
      if (variant === 'operator') {
        return selectLevel;
      }
      const unionLevel = ts.object(
        {
          union_all: ts.array(relation, {
            minItems: 2,
          }),
          with: queryWithClauseSchema(slots),
          order_by: clauses.orderBy,
          limit: clauses.limit,
        },
        {
          required: ['union_all'],
          ...mutuallyExclusive('union_all', UNION_EXCLUDED_KEYS),
        },
      );
      return ts.oneOf([selectLevel, unionLevel]);
    },
  );
}

/** Wraps each named SQL value position with the host's expression schema. */
type QueryValueSlotSchema = (name: string, literal: Schema) => Schema;

/** Clause schemas shared by queries and operators with the same value expressions. */
export interface StructuredQueryClauseSchemas {
  /**
   * The schema of a relation position: `from`, a `union_all` arm, and a join
   * target's `from`. Without it, a relation position accepts a table
   * expression or the nested query.
   */
  relation?: Schema;
  select: Schema;
  where: Schema;
  groupBy: Schema;
  orderBy: Schema;
  limit: Schema;
}

const literalQueryClauses: StructuredQueryClauseSchemas = {
  select: querySelectClauseSchema,
  where: queryWhereExpressionSchema,
  groupBy: queryGroupByClauseSchema,
  orderBy: queryOrderByClauseSchema,
  limit: queryLimitClauseSchema,
};

/** Builds reusable clauses while retaining each SQL position inside expression branches. */
export function createStructuredQueryClauseSchemas(
  withValue: QueryValueSlotSchema,
): StructuredQueryClauseSchemas {
  return {
    select: dynamicSelectClauseSchema(withValue),
    where: withValue('QueryWhereExpression', queryWhereExpressionSchema),
    groupBy: dynamicGroupByClauseSchema(withValue),
    orderBy: withValue('QueryOrderByClause', queryOrderByClauseSchema),
    limit: withValue('QueryLimitClause', queryLimitClauseSchema),
  };
}

/**
 * Builds structured queries with host-defined nested queries and value expressions.
 * Clause schemas can be shared with operators. Without overrides, nested queries
 * use this same schema and all value positions are literal.
 */
export function createStructuredQuerySchema<TQueryRef extends QueryRef, TValue>(
  querySchema: Schema<TQueryRef>,
  clauses: StructuredQueryClauseSchemas,
): Schema<DynamicStructuredQuery<TQueryRef, TValue>>;

export function createStructuredQuerySchema<TQueryRef extends QueryRef>(
  querySchema: Schema<TQueryRef>,
): Schema<DynamicStructuredQuery<TQueryRef>>;

export function createStructuredQuerySchema(): Schema<StructuredQuery>;

export function createStructuredQuerySchema(
  querySchema?: Schema<QueryRef>,
  clauses?: StructuredQueryClauseSchemas,
) {
  return buildStructuredQuerySchema('query', querySchema, clauses);
}

/**
 * The operator-form counterpart of {@link createStructuredQuerySchema}: the
 * same clauses with no `from` slot — see {@link DynamicStructuredQueryOperator}.
 */
export function createStructuredQueryOperatorSchema<TQueryRef extends QueryRef, TValue>(
  querySchema: Schema<TQueryRef>,
  clauses: StructuredQueryClauseSchemas,
): Schema<DynamicStructuredQueryOperator<TQueryRef, TValue>>;

export function createStructuredQueryOperatorSchema(
  querySchema?: Schema<QueryRef>,
  clauses?: StructuredQueryClauseSchemas,
) {
  return buildStructuredQuerySchema('operator', querySchema, clauses);
}

function buildStructuredQuerySchema(
  variant: 'query' | 'operator',
  querySchema?: Schema<QueryRef>,
  clauses: StructuredQueryClauseSchemas = literalQueryClauses,
) {
  return structuredQueryObjectSchema(
    clauses,
    variant,
  )({
    query: querySchema ?? ts.lazy(() => structuredQuerySchema),
  });
}

/**
 * The `group_by` schema with host-defined values: an expression is
 * admitted as the whole clause *and* as a single dimension inside the list, so
 * one varying breakdown doesn't force every sibling dimension to be restated.
 */
function dynamicGroupByClauseSchema(withValue: QueryValueSlotSchema): Schema {
  const item = withValue('QueryGroupByExpression', queryGroupByExpressionSchema);
  return withValue(
    'QueryGroupByClause',
    ts.oneOf([item, ts.array(item), groupingSetsClauseSchema(item)]),
  );
}

/**
 * The `select` schema with host-defined values: an expression is
 * admitted at every position it may appear — the whole clause, a single item,
 * or an `as` map's value. The value position is what makes
 * `{ as: { Metric: <expression> } }` — one named column driven from state —
 * validate, not just a whole-clause expression. `select` is the only value
 * position with this nesting, so it gets a dedicated builder rather than the
 * flat `withValue`.
 *
 * The expression is admitted once per nesting level, never twice on one path:
 * an item already reaches it, so adding it to the clause as well would make a
 * bare expression match two branches of the same `oneOf` and validate as
 * neither.
 */
function dynamicSelectClauseSchema(withValue: QueryValueSlotSchema): Schema {
  const aliasMap = aliasMapSchema(withValue('QuerySelectValue', querySelectValueSchema));
  const item = withValue(
    'QuerySelectItem',
    ts.oneOf([aliasMap, queryResultColumnSchema, queryGroupingLabelSchema]),
  );
  return withValue('QuerySelectClause', ts.oneOf([item, ts.array(item)]));
}

const structuredQuerySchema = ts.exact<StructuredQuery>()(
  dbDocument.def('StructuredQuery', createStructuredQuerySchema()),
);
