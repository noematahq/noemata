import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { NULL, ONE, TRUE, ZERO } from '@noemata/sql/query_literals.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryQueryExpressionNode,
  type QueryRelationNode,
  type QuerySelectItemNode,
  type QuerySelectNode,
  type QuerySortNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { queryTemplate, type TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type {
  ContextSlotValue,
  TemplateInput,
  TemplateSlots,
  TemplateValues,
} from '@noemata/sql/query_template_slot.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { sortNodes } from '@noemata/sql/structured_query_to_node.ts';
import {
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { AlertOrderBy } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import {
  boundStatementQuery,
  NODE_QUERY_SOURCE,
  NODE_QUERY_SOURCE_RELATION,
  singleLevelQuery,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { statementOf } from '../../db/instance_statement.ts';
import { selectItemName } from './detection_query.ts';
import type { AlertGroupsNode } from './alert_groups_node.ts';
import {
  ALERT_JOIN_ALIASES,
  ALERT_INTERNAL_COLUMN_PREFIX,
  ALERT_JOIN_COLUMNS,
  ALERT_ORDER_COLUMN,
  ALERT_PRESENT_COLUMN,
  ALERT_PRESENT_ITEM,
  ALERT_TRANSITION_COLUMNS,
  alertEnterColumn,
  alertFlagAlias,
  alertLeaveColumn,
  alertPriorColumn,
} from './alert_columns.ts';
import type { AlertMachineConfig } from './alert_config.ts';
import {
  CONDITION_KIND_LITERALS,
  LEVEL_COMPARATORS,
  LEVEL_LITERALS,
  LEVEL_RANKS,
  levelCase,
  type LevelComparator,
} from './alert_level_case.ts';
import { ALERT_KEY_COLUMN, ALERT_STATE_COLUMNS, alertStateColumns } from './alert_state.ts';
import { DETECTION_KIND_COLUMN, DETECTION_LEVEL_COLUMN } from './detection_columns.ts';
import {
  detectionColumnItem,
  detectionColumnItems,
  evaluationColumnItem,
} from './detection_column_items.ts';

const EVALUATION = ALERT_JOIN_ALIASES.evaluation;
const PRIOR = ALERT_JOIN_ALIASES.prior;
/** The identifier the join query reads the carried state under, as the structured query walk names a join's `from`. */
export const PRIOR_SOURCE = '__inline_full_join_from';

/** The evaluation's column `name`. */
const current = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([EVALUATION, name]);
/** The carried state's column `name`. */
const prior = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([PRIOR, name]);

const ROW_NUMBER = q.cached.call('row_number');
const ORDER_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ORDER_COLUMN);
const KEY_ALIAS = q.cached.unqualifiedIdentifier(ALERT_KEY_COLUMN);
/** The instance's key over the evaluation and the carried state. */
const INSTANCE_KEY = q.cached.coalesceCall([
  current(q.cached, ALERT_KEY_COLUMN),
  prior(q.cached, ALERT_KEY_COLUMN),
]);
const KEY_ITEM = q.cached.aliasedSelectItem(q.cached.selectItem(INSTANCE_KEY), KEY_ALIAS);
/** The join condition: the evaluation's key equals the carried key. */
const KEY_ON = q.cached.equal(
  current(q.cached, ALERT_KEY_COLUMN),
  prior(q.cached, ALERT_KEY_COLUMN),
);
const COUNT_STAR = q.cached.aggregate('count', { star: {} });
/** The number of evaluation rows of each instance. */
const DUPLICATES_ITEM = q.cached.selectItemAs(
  ALERT_JOIN_COLUMNS.duplicates,
  q.cached.overWindow(COUNT_STAR, { partition_by: [INSTANCE_KEY] }),
);
const EVALUATION_ALIAS = q.cached.unqualifiedIdentifier(EVALUATION);
/** The join query's evaluation relation of a machine whose evaluation selects the flags. */
export const EVALUATION_RELATION = q.cached.aliasedRelation(
  NODE_QUERY_SOURCE_RELATION,
  EVALUATION_ALIAS,
);
const PRIOR_RELATION = q.cached.aliasedRelation(
  q.cached.ident(PRIOR_SOURCE),
  q.cached.unqualifiedIdentifier(PRIOR),
);
const RETAINED = q.cached.binary(
  q.cached.ident(ALERT_TRANSITION_COLUMNS.retained),
  { equal: {} },
  TRUE,
);
const OUTPUT_WHERE = q.cached.or(
  q.cached.isNotNull(q.cached.ident(ALERT_PRESENT_COLUMN)),
  q.cached.or(
    q.cached.isNotNull(q.cached.ident(DETECTION_LEVEL_COLUMN)),
    q.cached.isNotNull(q.cached.ident(DETECTION_KIND_COLUMN)),
  ),
);

const PRESENT = q.cached.isNotNull(current(q.cached, ALERT_PRESENT_COLUMN));
const KNOWN = q.cached.isNotNull(prior(q.cached, ALERT_STATE_COLUMNS.lastOccurrenceMs));
const OCCUPIED = q.cached.and([
  KNOWN,
  q.cached.or(
    q.cached.isNotNull(prior(q.cached, ALERT_STATE_COLUMNS.level)),
    q.cached.isNotNull(prior(q.cached, ALERT_STATE_COLUMNS.gateOccurrences)),
  ),
]);
const PRIOR_LEVEL = prior(q.cached, ALERT_STATE_COLUMNS.level);

/**
 * Compares a Boolean flag using `0` and `1` literals. ClickHouse represents
 * `Bool` as `UInt8`, and a Boolean column from a JOIN is `Nullable(UInt8)`.
 * Integer literals let ClickHouse and the in-memory planner infer matching
 * `UInt8` operands for `coalesce` and the comparison.
 */
const flag = (build: QueryBuilder, value: QueryExpressionNode): QueryExpressionNode =>
  build.equal(build.coalesceCall([value, ZERO]), ONE);

/** Each level's flag over the evaluation's column `column(level)`. */
function levelFlags(
  build: QueryBuilder,
  column: (level: AlertLevel) => string,
): Record<AlertLevel, QueryExpressionNode> {
  return {
    critical: flag(build, current(build, column('critical'))),
    warning: flag(build, current(build, column('warning'))),
    info: flag(build, current(build, column('info'))),
  };
}

/** Each level's flag over its enter or leave column. */
const ENTER_FLAGS = levelFlags(q.cached, alertEnterColumn);
const LEAVE_FLAGS = levelFlags(q.cached, alertLeaveColumn);

/** `sum(if condition then 1 else 0) OVER ()`. */
const sumOver = (build: QueryBuilder, condition: QueryExpressionNode): QueryExpressionNode =>
  build.overWindow(
    build.aggregate('sum', {
      expressions: [build.when([{ when: condition, then: ONE }], ZERO)],
    }),
    {},
  );

/**
 * The level an instance holds this occurrence: a held level until its leave
 * flag is set, or a level whose enter flag is set. A level that is not
 * configured never enters and always leaves.
 */
function evaluatedLevel(build: QueryBuilder): QueryExpressionNode {
  const priorRank = levelRank(build, PRIOR_LEVEL);
  return build.when(
    [
      {
        when: PRESENT,
        then: build.when(
          ALERT_LEVELS.flatMap((level) => [
            {
              when: build.and([
                build.binary(priorRank, { greater_than_or_equal: {} }, LEVEL_RANKS[level]),
                build.not(LEAVE_FLAGS[level]),
              ]),
              then: LEVEL_LITERALS[level],
            },
            { when: ENTER_FLAGS[level], then: LEVEL_LITERALS[level] },
          ]),
          NULL,
        ),
      },
    ],
    NULL,
  );
}
const OCCUPIED_SUM = sumOver(q.cached, OCCUPIED);
const ORDER_RANKING: readonly QuerySortNode[] = [
  q.cached.ascending(current(q.cached, ALERT_ORDER_COLUMN)),
];

/** `row_number() OVER (ORDER BY orderBy)`, built when a machine is constructed. */
const rowRank = (build: QueryBuilder, orderBy: readonly QuerySortNode[]): QueryExpressionNode =>
  build.overWindow(ROW_NUMBER, { order_by: [...orderBy] });

/** The level an instance holds this occurrence ({@link evaluatedLevel}). */
const EVALUATED = evaluatedLevel(q.cached);
/** A present instance with a level and without machine state, which the limit may turn away. */
const CANDIDATE = q.cached.and([PRESENT, q.cached.isNotNull(EVALUATED), q.cached.not(OCCUPIED)]);
const CANDIDATES = sumOver(q.cached, CANDIDATE);
const CANDIDATE_FIRST = q.cached.descending(CANDIDATE);
const RANK_FIRST = q.cached.descending(levelRank(q.cached, EVALUATED));
const EVALUATED_ITEM = q.cached.selectItemAs(ALERT_JOIN_COLUMNS.evaluated, EVALUATED);

/** The parameter that a machine with an instance limit passes the limit as ({@link alertLimitParameters}). */
const LIMIT_PARAMETER = '_alert_limit';

/**
 * The instance limit as an `Int64`. The parameter is a `Float64`, so every
 * limit gives the parameter one type, and the cast gives the arithmetic of
 * {@link REJECTED} an integer operand.
 */
const LIMIT = q.cached.cast(q.cached.placeholder(LIMIT_PARAMETER, 'float64'), 'int64');

/**
 * A candidate whose rank is within the free slots under the instance limit:
 * `<occupied> + <rank> <= <limit>`. Every operand of the conjunction starts
 * with a fixed expression, so the composer keeps one body for the template.
 */
const ADMITTED = queryTemplate({ rank: 'expression' }, ({ rank }, tq) =>
  tq.binary(
    CANDIDATE,
    { and: {} },
    tq.binary(tq.binary(OCCUPIED_SUM, { add: {} }, rank), { less_than_or_equal: {} }, LIMIT),
  ),
);

/**
 * The candidates turned away. A limit lowered below the occupied count
 * leaves no free slot rather than a negative number of them, so the count
 * turned away is the candidates beyond the clamped capacity.
 */
const REJECTED = q.cached.call('greatest', [
  q.cached.binary(
    CANDIDATES,
    { subtract: {} },
    q.cached.call('greatest', [q.cached.binary(LIMIT, { subtract: {} }, OCCUPIED_SUM), ZERO]),
  ),
  ZERO,
]);
const LIMITED_REJECTED_ITEM = q.cached.selectItemAs(ALERT_JOIN_COLUMNS.rejected, REJECTED);

const ADMITTED_ALIAS = q.cached.unqualifiedIdentifier(ALERT_JOIN_COLUMNS.admitted);
const ADMITTED_CANDIDATE_ITEM = q.cached.aliasedSelectItem(
  q.cached.selectItem(CANDIDATE),
  ADMITTED_ALIAS,
);
/**
 * The rejected count of a machine without an instance limit: `0` as an
 * `Int64`, the type of {@link REJECTED}, so machines with and without a
 * limit give the statements downstream of the join one schema.
 */
const UNLIMITED_REJECTED_ITEM = q.cached.selectItemAs(
  ALERT_JOIN_COLUMNS.rejected,
  q.cached.cast(ZERO, 'int64'),
);

/** The prior state items, read from the carried state. */
const PRIOR_ITEMS = priorItems(q.cached, Object.values(ALERT_STATE_COLUMNS));

/** `p.<name> AS <prior column of name>` of each state column of `names`. */
function priorItems(build: QueryBuilder, names: readonly string[]): readonly QuerySelectItemNode[] {
  return names.map((name) => build.selectItemAs(alertPriorColumn(name), prior(build, name)));
}
const KNOWN_ITEM = q.cached.selectItemAs(ALERT_JOIN_COLUMNS.known, KNOWN);

/**
 * The reading `value` as the ranking's double. Unsigned readings and signed
 * comparator deltas need one numeric type in CASE branches, and the cast must
 * also accept the absent reading of an identity detection.
 */
function rankingValue(
  value: TemplateInput<QueryExpressionNode>,
  tq: TemplateQueryFactories,
): TemplateInput<QueryExpressionNode> {
  return tq.cast(tq.coalesceCall([value, ZERO]), 'float64');
}

/**
 * How far the reading `ranking` is past a level's comparator of the kind
 * `kind`: past an `above` or `below` bound, deep inside a `between` band,
 * or outside an `outside` band, and the reading's magnitude for a level
 * without a comparator.
 */
function comparatorDistance(
  ranking: TemplateInput<QueryExpressionNode>,
  { kind, low, high }: LevelComparator,
  tq: TemplateQueryFactories,
): TemplateInput<QueryExpressionNode> {
  const is = (name: ComparatorKind) =>
    tq.binary(kind, { equal: {} }, CONDITION_KIND_LITERALS[name]);
  const positive = (value: TemplateInput<QueryExpressionNode>) =>
    tq.call('greatest', [value, ZERO]);
  return tq.case({
    branches: [
      { when: is('above'), then: positive(tq.binary(ranking, { subtract: {} }, low)) },
      { when: is('below'), then: positive(tq.binary(low, { subtract: {} }, ranking)) },
      {
        when: is('between'),
        then: positive(
          tq.call('least', [
            tq.binary(ranking, { subtract: {} }, low),
            tq.binary(high, { subtract: {} }, ranking),
          ]),
        ),
      },
      {
        when: is('outside'),
        then: positive(
          tq.call('greatest', [
            tq.binary(low, { subtract: {} }, ranking),
            tq.binary(ranking, { subtract: {} }, high),
          ]),
        ),
      },
    ],
    else: tq.call('abs', [ranking]),
  });
}

/**
 * How far the reading `value` is past the evaluated level's condition, the
 * admission ranking's second key: 0 without a reading, the comparator
 * distance of a level with a comparator, and the reading's magnitude
 * otherwise. Each level's comparator kind and bounds are parameters
 * ({@link LEVEL_COMPARATORS}), so every machine shares the template body.
 */
const CONDITION_DISTANCE = queryTemplate({ value: 'expression' }, ({ value }, tq) => {
  const ranking = rankingValue(value, tq);
  return tq.when(
    [{ when: tq.isNull(value), then: ZERO }],
    tq.simpleCase(
      EVALUATED,
      ALERT_LEVELS.map((level) => ({
        when: LEVEL_LITERALS[level],
        then: comparatorDistance(ranking, LEVEL_COMPARATORS[level], tq),
      })),
      tq.call('abs', [ranking]),
    ),
  );
});

/** A comparator's kind. */
type ComparatorKind = 'above' | 'below' | 'between' | 'outside';

/**
 * Whether the reading `value` satisfies `level`'s comparator
 * ({@link LEVEL_COMPARATORS}). A NULL reading, and a level whose condition is
 * not a comparator, satisfies none.
 */
function comparatorMatched(
  value: TemplateInput<QueryExpressionNode>,
  level: AlertLevel,
  tq: TemplateQueryFactories,
): TemplateInput<QueryExpressionNode> {
  const { kind, low, high } = LEVEL_COMPARATORS[level];
  const holds = (name: ComparatorKind, comparison: TemplateInput<QueryExpressionNode>) =>
    tq.binary(
      tq.binary(kind, { equal: {} }, CONDITION_KIND_LITERALS[name]),
      { and: {} },
      comparison,
    );
  return tq.binary(
    tq.binary(
      holds('above', tq.binary(value, { greater_than: {} }, low)),
      { or: {} },
      holds('below', tq.binary(value, { less_than: {} }, low)),
    ),
    { or: {} },
    tq.binary(
      holds(
        'between',
        tq.binary(
          tq.binary(value, { greater_than_or_equal: {} }, low),
          { and: {} },
          tq.binary(value, { less_than_or_equal: {} }, high),
        ),
      ),
      { or: {} },
      holds(
        'outside',
        tq.binary(
          tq.binary(value, { less_than: {} }, low),
          { or: {} },
          tq.binary(value, { greater_than: {} }, high),
        ),
      ),
    ),
  );
}

/** The slots of {@link COMPUTED_FLAGS_QUERY}: the column holding the reading, and the context. */
const COMPUTED_FLAGS_SLOTS = { value_column: 'identifier', context: 'context' } as const;

/**
 * The evaluation with the presence marker and each level's flags appended,
 * which the transition computes for a machine whose flags the evaluation
 * does not select. A level enters when the reading in the column
 * `value_column` satisfies its comparator, and leaves otherwise, so a NULL
 * reading leaves every level.
 */
const COMPUTED_FLAGS_QUERY = queryTemplate(
  'statement',
  COMPUTED_FLAGS_SLOTS,
  ({ value_column, context }, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        ALERT_PRESENT_ITEM,
        ...ALERT_LEVELS.flatMap((level) => {
          const matched = comparatorMatched(value_column, level, tq);
          return [
            tq.aliasedSelectItem(
              tq.selectItem(tq.when([{ when: matched, then: ONE }], ZERO)),
              alertFlagAlias('enter', level),
            ),
            tq.aliasedSelectItem(
              tq.selectItem(tq.when([{ when: matched, then: ZERO }], ONE)),
              alertFlagAlias('leave', level),
            ),
          ];
        }),
      ],
      from: NODE_QUERY_SOURCE_RELATION,
      context,
    }),
);

/**
 * The join query's evaluation relation of a machine whose transition
 * computes the flags from the reading in `value_column`
 * ({@link COMPUTED_FLAGS_QUERY}).
 */
export function computedFlagsEvaluation(
  { value_column, context }: TemplateSlots<typeof COMPUTED_FLAGS_SLOTS>,
  tq: TemplateQueryFactories,
): TemplateInput<QueryRelationNode> {
  return tq.aliasedRelation(
    COMPUTED_FLAGS_QUERY.compose({ value_column, context }),
    EVALUATION_ALIAS,
  );
}

/** `SELECT *, <rank> AS order FROM <evaluation> ORDER BY <sorts>`. */
const ORDER_QUERY = queryTemplate(
  'statement',
  { rank: 'expression', order_by: { list: 'sort' }, context: 'context' },
  ({ rank, order_by, context }, tq) =>
    tq.select({
      items: [tq.selectStar(), tq.aliasedSelectItem(tq.selectItem(rank), ORDER_ALIAS)],
      from: NODE_QUERY_SOURCE_RELATION,
      order_by,
      context,
    }),
);

/**
 * The slots of the join query: the instance items, the evaluation's other
 * columns, and the context. The evaluation selects the key column, so no
 * slot depends on the group dimensions' key expression.
 */
export const JOIN_SLOTS = {
  instance: { list: 'select_item' },
  columns: { list: 'select_item' },
  context: 'context',
} as const;

/**
 * The slot a machine with an instance limit adds: the candidate's rank. The
 * limit is a parameter ({@link alertLimitParameters}).
 */
export const JOIN_LIMIT_SLOTS = {
  rank: 'expression',
} as const;

/**
 * The slot of the join query's evaluation relation (`c`):
 * {@link EVALUATION_RELATION}, or the evaluation with computed flags
 * ({@link computedFlagsEvaluation}).
 */
const JOIN_EVALUATION_SLOTS = { evaluation: 'relation' } as const;

/**
 * The full join of the evaluation (`c`) with the carried state (`p`) on the
 * key column, which the evaluation statement selects: the key, the instance
 * columns, the evaluation's other columns, then the prior state and verdict
 * columns, with `admitted` and `rejected` as the admission items.
 */
function joinQuery(
  slots: TemplateSlots<typeof JOIN_SLOTS & typeof JOIN_EVALUATION_SLOTS>,
  admitted: TemplateInput<QuerySelectItemNode>,
  rejected: TemplateInput<QuerySelectItemNode>,
  tq: TemplateQueryFactories,
): TemplateInput<QuerySelectNode> {
  return tq.select({
    items: [
      KEY_ITEM,
      slots.instance,
      slots.columns,
      ...PRIOR_ITEMS,
      KNOWN_ITEM,
      EVALUATED_ITEM,
      admitted,
      rejected,
      DUPLICATES_ITEM,
    ],
    from: tq.join({
      full: { left: slots.evaluation, right: PRIOR_RELATION, condition: { on: KEY_ON } },
    }),
    context: slots.context,
  });
}

/**
 * The join query of a machine without an instance limit, which admits every
 * candidate and rejects none, and of a machine with one.
 */
export const JOIN_QUERIES = {
  unlimited: queryTemplate('statement', { ...JOIN_SLOTS, ...JOIN_EVALUATION_SLOTS }, (slots, tq) =>
    joinQuery(slots, ADMITTED_CANDIDATE_ITEM, UNLIMITED_REJECTED_ITEM, tq),
  ),
  limited: queryTemplate(
    'statement',
    { ...JOIN_SLOTS, ...JOIN_EVALUATION_SLOTS, ...JOIN_LIMIT_SLOTS },
    (slots, tq) =>
      joinQuery(
        slots,
        tq.aliasedSelectItem(tq.selectItem(ADMITTED.compose({ rank: slots.rank })), ADMITTED_ALIAS),
        LIMITED_REJECTED_ITEM,
        tq,
      ),
  ),
} as const;

/** The rows the transition retained, projected to the state columns. */
const STATE_PROJECTION = queryTemplate(
  'statement',
  { items: { list: 'select_item' }, context: 'context' },
  ({ items, context }, tq) =>
    tq.select({ items, from: NODE_QUERY_SOURCE_RELATION, where: RETAINED, context }),
);

/** The output columns that follow the evaluation's own. */
const OUTPUT_ITEMS: readonly QuerySelectItemNode[] = [
  ...detectionColumnItems(q.cached, [
    DETECTION_LEVEL_COLUMN,
    DETECTION_KIND_COLUMN,
    ALERT_STATE_COLUMNS.firedAt,
    ALERT_STATE_COLUMNS.levelSince,
  ]),
  q.cached.selectItemAs('has_data', q.cached.isNotNull(q.cached.ident(ALERT_PRESENT_COLUMN))),
];

/**
 * Present evaluation rows without internal columns, plus the held level,
 * transition kind, firing episode start time, and the time the level began.
 */
const OUTPUT_PROJECTION = queryTemplate(
  'statement',
  { columns: { list: 'select_item' }, context: 'context' },
  ({ columns, context }, tq) =>
    tq.select({
      items: [columns, ...OUTPUT_ITEMS],
      from: NODE_QUERY_SOURCE_RELATION,
      where: OUTPUT_WHERE,
      context,
    }),
);

/** The order stage's arguments for an authored `order_by`: the row rank and the sorts. */
export interface AlertOrder {
  readonly rank: QueryExpressionNode;
  readonly order_by: readonly QuerySortNode[];
}

/** Passes the rank and the sorts of `order` to `mark`. */
export function markAlertOrder(
  { rank, order_by: orderBy }: MarkedFields<AlertOrder, { rank: 'mark'; order_by: 'mark' }>,
  mark: InternedMark,
): void {
  mark.node(rank);
  for (const sort of orderBy) {
    mark.node(sort);
  }
}

/** The order stage's arguments of an authored `order_by`. */
export function alertOrder(build: QueryBuilder, orderBy: AlertOrderBy): AlertOrder {
  const sorts = sortNodes(orderBy);
  return { rank: rowRank(build, sorts), order_by: sorts };
}

/**
 * The order stage an authored `order_by` adds ahead of the machine, which
 * every machine shares. It returns the evaluation in that order with each
 * row's rank appended, so the join query can admit candidates in the
 * authored order. A run binds the evaluation under `NODE_QUERY_SOURCE` and
 * passes the machine's {@link AlertOrder} as its arguments.
 */
const ORDER_STAGE_QUERY = singleLevelQuery<AlertOrder>((context, { rank, order_by }) =>
  ORDER_QUERY.bind({ rank, order_by, context }),
);

/** A run of the order stage of `order` over `evaluation`. */
export function alertOrderRun(
  order: AlertOrder,
  evaluation: AbstractExpression,
): NodeQueryRun<AlertOrder> {
  return { query: ORDER_STAGE_QUERY, tables: [[NODE_QUERY_SOURCE, evaluation]], arguments: order };
}

/**
 * The arguments of a join query apart from the context: the
 * {@link JOIN_SLOTS} values, and the {@link JOIN_LIMIT_SLOTS} values of a
 * machine with an instance limit, or `null` without one.
 */
export interface AlertJoinArguments {
  readonly values: {
    readonly instance: QueryListNode<QuerySelectItemNode>;
    readonly columns: readonly QuerySelectItemNode[];
  };
  readonly limited: TemplateValues<typeof JOIN_LIMIT_SLOTS> | null;
}

/**
 * The join query's arguments over the evaluation's columns `columns`: the
 * instance items, the evaluation's columns other than the instance columns
 * and the key, and the candidate rank and the limit of a machine with an
 * instance limit. A machine builds them when it is constructed, over the
 * join parts of its group dimensions. The rank reads each level's comparator
 * from its parameters ({@link LEVEL_COMPARATORS}).
 */
export function alertJoinArguments(
  build: QueryBuilder,
  options: {
    groups: AlertGroupsNode;
    /**
     * Evaluation columns the state carries beside the group dimensions. An
     * absent instance reads its stored value, so a transition row for it
     * carries the value its last present occurrence observed.
     */
    carried: readonly string[];
    config: AlertMachineConfig;
  },
  columns: readonly string[],
): AlertJoinArguments {
  const { groups, carried, config } = options;
  const instanceColumns = new Set([ALERT_KEY_COLUMN, ...groups.names, ...carried]);
  const values = {
    instance: groups.instanceItems.concat(...carried.map((name) => carriedItem(build, name))),
    columns: columns
      .filter((name) => !instanceColumns.has(name))
      .map((name) => evaluationColumnItem(build, name)),
  };
  if (config.limit === null) {
    return { values, limited: null };
  }
  const ranking: readonly QuerySortNode[] =
    config.orderBy === null
      ? [
          RANK_FIRST,
          build.descending(
            build.bind(CONDITION_DISTANCE, {
              value: config.valueColumn === null ? NULL : current(build, config.valueColumn),
            }),
          ),
          ...groups.valueSorts,
        ]
      : ORDER_RANKING;
  return {
    values,
    limited: { rank: rowRank(build, [CANDIDATE_FIRST, ...ranking]) },
  };
}

/** `coalesce(c.<name>, p.<name>) AS <name>` of the carried column `name`. */
function carriedItem(build: QueryBuilder, name: string): QuerySelectItemNode {
  return build.selectItemAs(name, build.coalesceCall([current(build, name), prior(build, name)]));
}

/**
 * The columns of the join's rows of a machine with the instance columns
 * `instanceColumns` over the evaluation's columns `evaluationColumns`, which
 * include the key, in order ({@link alertJoinArguments}).
 */
export function alertJoinColumns(
  instanceColumns: readonly string[],
  evaluationColumns: readonly string[],
): readonly string[] {
  const instance = new Set([ALERT_KEY_COLUMN, ...instanceColumns]);
  return [
    ALERT_KEY_COLUMN,
    ...instanceColumns,
    ...evaluationColumns.filter((name) => !instance.has(name)),
    ...[...PRIOR_ITEMS, KNOWN_ITEM, EVALUATED_ITEM].map(selectItemName),
    ALERT_JOIN_COLUMNS.admitted,
    ALERT_JOIN_COLUMNS.rejected,
    ALERT_JOIN_COLUMNS.duplicates,
  ];
}

/** The join statement over `args` and an evaluation that selects the flags, under the root level's `context`. */
export function alertJoinStatement(
  args: AlertJoinArguments,
  context: ContextSlotValue,
): QueryQueryExpressionNode {
  const evaluation = EVALUATION_RELATION;
  return args.limited === null
    ? JOIN_QUERIES.unlimited.bind({ ...args.values, evaluation, context })
    : JOIN_QUERIES.limited.bind({ ...args.values, ...args.limited, evaluation, context });
}

/**
 * The parameter value of the instance limit `limit` of a machine, which a
 * run of its transition passes, or none for a machine without a limit.
 */
export function alertLimitParameters(limit: number | null): Readonly<Record<string, number>> {
  return limit === null ? {} : { [LIMIT_PARAMETER]: limit };
}

/** The state projection's items over `instanceColumns`. */
export function alertStateItems(
  build: QueryBuilder,
  instanceColumns: readonly string[],
): readonly QuerySelectItemNode[] {
  return detectionColumnItems(build, alertStateColumns(instanceColumns));
}

/**
 * The state to carry, which every machine shares: the rows the transition
 * retained, projected to the state columns. A run passes the machine's
 * statement ({@link alertStateProjection}).
 */
const STATE_PROJECTION_QUERY = boundStatementQuery();

/**
 * The output rows, which every machine shares: present evaluation rows
 * without internal columns, plus the held level, transition kind, firing
 * episode start time, and the time the level began. A run passes the
 * machine's statement ({@link alertOutputProjection}).
 */
const OUTPUT_PROJECTION_QUERY = boundStatementQuery();

/**
 * The state projection to the state columns `items`, which a machine binds
 * with `build`, the builders of its workflow, when it is constructed: an
 * instance statement when `kept` (`AlertMachineInput.kept`).
 */
export function alertStateProjection(
  build: QueryBuilder,
  items: readonly QuerySelectItemNode[],
  kept: boolean,
): BoundStatement {
  return statementOf(
    build.bind(STATE_PROJECTION, { items, context: STATE_PROJECTION_QUERY.renderContexts[0] }),
    kept,
  );
}

/**
 * The output projection of the evaluation's columns `columns`
 * ({@link alertOutputColumns}), which a machine binds with `build` when it
 * is constructed: an instance statement when `kept`.
 */
export function alertOutputProjection(
  build: QueryBuilder,
  columns: readonly QuerySelectItemNode[],
  kept: boolean,
): BoundStatement {
  return statementOf(
    build.bind(OUTPUT_PROJECTION, { columns, context: OUTPUT_PROJECTION_QUERY.renderContexts[0] }),
    kept,
  );
}

/** A run of the state projection `statement` over the transition rows `advanced`. */
export function alertStateProjectionRun(
  statement: BoundStatement,
  advanced: AbstractExpression,
): NodeQueryRun<BoundStatement> {
  return {
    query: STATE_PROJECTION_QUERY,
    tables: [[NODE_QUERY_SOURCE, advanced]],
    arguments: statement,
  };
}

/** A run of the output projection `statement` over the transition rows `advanced`. */
export function alertOutputProjectionRun(
  statement: BoundStatement,
  advanced: AbstractExpression,
): NodeQueryRun<BoundStatement> {
  return {
    query: OUTPUT_PROJECTION_QUERY,
    tables: [[NODE_QUERY_SOURCE, advanced]],
    arguments: statement,
  };
}

/** The columns of the output rows over the evaluation's columns `columns`, in order. */
export function alertOutputNames(columns: readonly string[]): readonly string[] {
  return [
    ...columns.filter((name) => !name.startsWith(ALERT_INTERNAL_COLUMN_PREFIX)),
    ...OUTPUT_ITEMS.map(selectItemName),
  ];
}

/**
 * The output projection's items of the evaluation's columns `columns`
 * without the internal ones. A column the state projection's `stateItems`
 * select reads that item.
 */
export function alertOutputColumns(
  build: QueryBuilder,
  columns: readonly string[],
  stateItems: readonly QuerySelectItemNode[],
): readonly QuerySelectItemNode[] {
  const selected = new Map(stateItems.map((item) => [selectItemName(item), item]));
  return columns
    .filter((name) => !name.startsWith(ALERT_INTERNAL_COLUMN_PREFIX))
    .map((name) => selected.get(name) ?? detectionColumnItem(build, name));
}

/**
 * A level cell's rank (`ALERT_LEVEL_RANK`), 0 for null. A prior level that
 * the machine no longer configures keeps its rank.
 */
export function levelRank(build: QueryBuilder, level: QueryExpressionNode): QueryExpressionNode {
  return levelCase(build, level, (name) => LEVEL_RANKS[name], ZERO);
}
