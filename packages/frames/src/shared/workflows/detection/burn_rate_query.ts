import {
  markSlotBinding,
  type InternedMark,
  type MarkedFields,
} from '@noemata/sql/interned_mark.ts';
import { NULL } from '@noemata/sql/query_literals.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryExpressionNode,
  type QueryGroupingElementNode,
  type QuerySelectItemNode,
  type QueryUnqualifiedIdentifierNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { queryTemplate, type QueryTemplate } from '@noemata/sql/query_template.ts';
import type { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import type {
  ContextSlotValue,
  SlotType,
  SlotValue,
  TemplateInput,
} from '@noemata/sql/query_template_slot.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { SLIMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { TIME_END } from '../../db/frame_runtime.ts';
import { statementOf } from '../../db/instance_statement.ts';
import type { QueryLevelOptions } from '../../db/query_level_context.ts';
import {
  StructuredNodeQueryNode,
  type BoundStatement,
  type NodeQueryLevel,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import {
  BURN_RATE_COLUMNS,
  BURN_RATE_PAIR_COLUMNS,
  BURN_RATE_VALID_COLUMN,
  BURN_RATE_JOIN_ALIASES,
  BURN_RATE_SLO_BURN_COLUMN,
  BURN_RATE_SYNTHESIZED_COLUMNS,
  burnRateReadingColumn,
} from './burn_rate_columns.ts';
import {
  BURN_RATE_PAIR_READINGS,
  BURN_RATE_READING_COUNT,
  BURN_RATE_SLO_READING,
  type BurnRateLattice,
} from './burn_rate_lattice.ts';
import { NULL_EXTENDED_JOIN_SETTINGS } from './detection_query.ts';
import { detectionColumnItems } from './detection_column_items.ts';
import type { BurnRateDetectionNode } from './detection_node.ts';
import type { AlertLevelsNode } from './alert_levels_node.ts';

/** The column `name` of the readings joined so far. */
const left = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([BURN_RATE_JOIN_ALIASES.left, name]);
/** The column `name` of the next reading. */
const right = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([BURN_RATE_JOIN_ALIASES.right, name]);

/** The last instant a ClickHouse `DateTime64` represents; `exhausts_at` reads NULL past it. */
const DATETIME64_MAX_MS = Date.UTC(2299, 11, 31, 23, 59, 59, 999);

/**
 * The identifiers of one evaluation window's counts and validation result.
 * Each identifier is both the alias of the window's items and the column
 * that the burns and the validity read.
 */
type ReadingColumns = readonly [
  good: QueryUnqualifiedIdentifierNode,
  total: QueryUnqualifiedIdentifierNode,
  valid: QueryUnqualifiedIdentifierNode,
];

/** The columns of a reading, in item order. */
const READING_COLUMN_NAMES = ['good', 'total', 'valid'] as const;

/** The columns of each reading, by the reading's index. */
const READING_COLUMNS: readonly ReadingColumns[] = readingColumns(q.cached);

/** The columns of each of the {@link BURN_RATE_READING_COUNT} readings, by the reading's index. */
function readingColumns(build: QueryBuilder): ReadingColumns[] {
  return Array.from({ length: BURN_RATE_READING_COUNT }, (_, reading): ReadingColumns => {
    const [good, total, valid] = READING_COLUMN_NAMES.map((name) =>
      build.unqualifiedIdentifier(burnRateReadingColumn(name, reading)),
    );
    return [good!, total!, valid!];
  });
}

/** `side.column AS column` of each of `columns`' identifiers, for one side of a join. */
const sideItems = (
  build: QueryBuilder,
  side: (build: QueryBuilder, name: string) => QueryExpressionNode,
  columns: ReadingColumns,
): QueryAliasedSelectItemNode[] =>
  columns.map((column) =>
    build.aliasedSelectItem(build.selectItem(side(build, column.body)), column),
  );

/** `lhs.column AS column` of each reading's columns, which every later join carries. */
const LEFT_ITEMS: readonly (readonly QueryAliasedSelectItemNode[])[] = readingSideItems(
  q.cached,
  left,
);
/** `rhs.column AS column` of each reading's columns, which the join that adds the reading selects. */
const RIGHT_ITEMS: readonly (readonly QueryAliasedSelectItemNode[])[] = readingSideItems(
  q.cached,
  right,
);
/** {@link sideItems} of each reading's columns. */
function readingSideItems(
  build: QueryBuilder,
  side: (build: QueryBuilder, name: string) => QueryExpressionNode,
): QueryAliasedSelectItemNode[][] {
  return READING_COLUMNS.map((columns) => sideItems(build, side, columns));
}

/** The reading of each burn of the burns level: each pair's long and short window, then the SLO window. */
const BURN_READINGS: readonly number[] = [
  ...BURN_RATE_PAIR_READINGS.flatMap((pair) => [pair.long, pair.short]),
  BURN_RATE_SLO_READING,
];

/** Whether a reading is valid: the SLI is not NULL, or the window has no events at all. */
const READING_VALID = queryTemplate(
  { sli: 'identifier', good: 'identifier', total: 'identifier' },
  ({ sli, good, total }, tq) =>
    tq.case({
      branches: [
        {
          when: tq.binary(
            tq.isNull(sli, { negated: true }),
            { or: {} },
            tq.binary(
              tq.binary(good, { equal: {} }, q.uncached.number(0)),
              { and: {} },
              tq.binary(total, { equal: {} }, q.uncached.number(0)),
            ),
          ),
          then: q.uncached.number(1),
        },
      ],
      else: q.uncached.number(0),
    }),
);

/**
 * One SLI reading over a trailing window: the source rows, optionally
 * filtered and grouped, projected to the group dimensions and the window's
 * counts. One template per combination of an authored `where` and
 * `group_by`, which a select body either has or lacks.
 */
const READINGS = {
  plain: queryTemplate(
    'statement',
    { source: 'relation', items: { list: 'select_item' }, context: 'context' },
    ({ source, items, context }, tq) => tq.select({ items, from: source, context }),
  ),
  filtered: queryTemplate(
    'statement',
    {
      source: 'relation',
      items: { list: 'select_item' },
      where: 'expression',
      context: 'context',
    },
    ({ source, items, where, context }, tq) => tq.select({ items, from: source, where, context }),
  ),
  grouped: queryTemplate(
    'statement',
    {
      source: 'relation',
      items: { list: 'select_item' },
      group_by: { list: 'grouping_element' },
      context: 'context',
    },
    ({ source, items, group_by, context }, tq) =>
      tq.select({ items, from: source, group_by, context }),
  ),
  filteredGrouped: queryTemplate(
    'statement',
    {
      source: 'relation',
      items: { list: 'select_item' },
      where: 'expression',
      group_by: { list: 'grouping_element' },
      context: 'context',
    },
    ({ source, items, where, group_by, context }, tq) =>
      tq.select({ items, from: source, where, group_by, context }),
  ),
};

/**
 * The full join of the readings so far (`lhs`, carrying the group
 * dimensions and the earlier windows' readings) with the next reading
 * (`rhs`) on the group dimensions. A chain over N readings binds this
 * template N − 1 times.
 */
const JOINED_READINGS = queryTemplate(
  'statement',
  {
    left: 'statement',
    right: 'statement',
    groups: { list: 'select_item' },
    prior: { list: 'select_item' },
    next: { list: 'select_item' },
    on: 'expression',
    context: 'context',
  },
  ({ left: leftReadings, right: next, groups, prior, next: nextItems, on, context }, tq) =>
    tq.select({
      items: [groups, prior, nextItems],
      from: tq.join({
        full: {
          left: tq.aliasedRelation(
            leftReadings,
            q.uncached.unqualifiedIdentifier(BURN_RATE_JOIN_ALIASES.left),
          ),
          right: tq.aliasedRelation(
            next,
            q.uncached.unqualifiedIdentifier(BURN_RATE_JOIN_ALIASES.right),
          ),
          condition: { on },
        },
      }),
      context,
    }),
);

/**
 * One window's burn as a multiple of the budget: `bad * scale / (total *
 * remainder)` with the two integer terms of {@link budgetTerms}, so a
 * reading exactly at a factor boundary compares exactly. A window with no
 * total, or no row at all after the join, burns 0.
 */
const BURN = queryTemplate(
  {
    good: 'unqualified_identifier',
    total: 'unqualified_identifier',
    scale: 'number',
    remainder: 'number',
  },
  ({ good: goodColumn, total: totalColumn, scale, remainder }, tq) => {
    const good = tq.call('coalesce', [goodColumn, q.uncached.number(0)]);
    const total = tq.call('coalesce', [totalColumn, q.uncached.number(0)]);
    // Native subtraction preserves small error counts; a large unsigned difference can overflow a signed result.
    const bad = tq.case({
      branches: [
        {
          when: tq.binary(
            good,
            { greater_than_or_equal: {} },
            tq.binary(tq.cast(total, 'float64'), { divide: {} }, q.uncached.number(2)),
          ),
          then: tq.cast(tq.binary(total, { subtract: {} }, good), 'float64'),
        },
      ],
      else: tq.binary(tq.cast(total, 'float64'), { subtract: {} }, tq.cast(good, 'float64')),
    });
    return tq.case({
      branches: [
        {
          when: tq.binary(total, { greater_than: {} }, q.uncached.number(0)),
          then: tq.binary(
            tq.binary(bad, { multiply: {} }, scale),
            { divide: {} },
            tq.call('nullif', [
              tq.binary(tq.cast(total, 'float64'), { multiply: {} }, remainder),
              q.uncached.number(0),
            ]),
          ),
        },
      ],
      else: q.uncached.number(0),
    });
  },
);

/** The burns level: each pair's long and short burn, the SLO window's burn, and the validity. */
const BURNS_LEVEL = queryTemplate(
  'statement',
  {
    from: 'statement',
    groups: { list: 'select_item' },
    burns: { list: 'select_item' },
    slo: 'select_item',
    valid: 'select_item',
    context: 'context',
  },
  ({ from, groups, burns, slo, valid, context }, tq) =>
    tq.select({ items: [groups, burns, slo, valid], from, context }),
);

const VALID_ITEM = q.cached.columnItem(BURN_RATE_VALID_COLUMN);
const VALID_ALIAS = q.cached.unqualifiedIdentifier(BURN_RATE_VALID_COLUMN);
const SLO_BURN_ALIAS = q.cached.unqualifiedIdentifier(BURN_RATE_SLO_BURN_COLUMN);
const EXHAUSTS_AT_ALIAS = q.cached.unqualifiedIdentifier(BURN_RATE_COLUMNS.exhaustsAt);
/** The alias of each pair's long and short burn, by column name. */
const PAIR_ALIASES = aliasesByName(
  q.cached,
  BURN_RATE_PAIR_COLUMNS.flatMap((pair) => [pair.long, pair.short]),
);

/** The unqualified identifier of each of `names`, by name. */
function aliasesByName(
  build: QueryBuilder,
  names: readonly string[],
): ReadonlyMap<string, QueryUnqualifiedIdentifierNode> {
  return new Map(names.map((name) => [name, build.unqualifiedIdentifier(name)]));
}

/** The alias of each pair's long and short burn, in the order of the burns level. */
const PAIR_BURN_ALIASES: readonly QueryUnqualifiedIdentifierNode[] = [...PAIR_ALIASES.values()];
/** Each pair's long and short burn column, as the synthesized level selects them. */
const PAIR_ITEMS = detectionColumnItems(
  q.cached,
  BURN_RATE_PAIR_COLUMNS.flatMap((pair) => [pair.long, pair.short]),
);
/** The index of the SLO window's burn after the pair burns. */
const SLO_BURN_INDEX = PAIR_BURN_ALIASES.length;
/**
 * `value`, the greatest long burn. Every lattice has one pair per entry of
 * {@link BURN_RATE_PAIR_COLUMNS}, so every evaluation selects the same item.
 */
const VALUE_ITEM = q.cached.selectItemAs(
  BURN_RATE_COLUMNS.value,
  q.cached.call(
    'greatest',
    BURN_RATE_PAIR_COLUMNS.map((pair) => PAIR_ALIASES.get(pair.long)!),
  ),
);

const BUDGET_REMAINING_ITEM = q.cached.selectItemAs(
  BURN_RATE_COLUMNS.budgetRemaining,
  q.cached.binary(q.cached.number(1), { subtract: {} }, q.cached.ident(BURN_RATE_SLO_BURN_COLUMN)),
);

/** The synthesized level: the pair burns, `value` (the greatest long burn) and `budget_remaining`. */
const SYNTHESIZED_LEVEL = queryTemplate(
  'statement',
  {
    from: 'statement',
    groups: { list: 'select_item' },
    pairs: { list: 'select_item' },
    value: 'select_item',
    context: 'context',
  },
  ({ from, groups, pairs, value, context }, tq) =>
    tq.select({
      items: [groups, VALID_ITEM, pairs, value, BUDGET_REMAINING_ITEM],
      from,
      context,
    }),
);

/**
 * `exhausts_at`, the instant the budget runs out at the current burn: the
 * occurrence end (`_time_end`) plus `budget_remaining × window / value`
 * milliseconds. A spent budget (`budget_remaining <= 0`) exhausts at the
 * occurrence end, no burn (`value <= 0`) never does, and a projection past
 * {@link DATETIME64_MAX_MS} reads NULL too. The offset is 0 where nothing
 * burns, so the integer cast never sees an infinity: ClickHouse evaluates
 * every CASE branch on every row when `short_circuit_function_evaluation`
 * is disabled, and the cast would then fail the statement.
 */
const EXHAUSTS_AT = queryTemplate({ window: 'number' }, ({ window }, tq) => {
  const value = q.uncached.ident(BURN_RATE_COLUMNS.value);
  const remaining = q.uncached.ident(BURN_RATE_COLUMNS.budgetRemaining);
  const end = q.uncached.ident(TIME_END);
  const burning = q.uncached.binary(value, { greater_than: {} }, q.uncached.number(0));
  const offset = tq.case({
    branches: [
      {
        when: burning,
        then: tq.binary(tq.binary(remaining, { multiply: {} }, window), { divide: {} }, value),
      },
    ],
    else: q.uncached.number(0),
  });
  const projection = tq.binary(end, { add: {} }, offset);
  return tq.case({
    branches: [
      { when: q.uncached.not(burning), then: NULL },
      {
        when: q.uncached.binary(remaining, { less_than_or_equal: {} }, q.uncached.number(0)),
        then: q.uncached.fromEpochMillis(end),
      },
      {
        when: tq.binary(projection, { greater_than: {} }, q.uncached.number(DATETIME64_MAX_MS)),
        then: NULL,
      },
    ],
    else: tq.fromEpochMillis(tq.cast(projection, 'int64')),
  });
});

const SYNTHESIZED_ITEMS = detectionColumnItems(q.cached, BURN_RATE_SYNTHESIZED_COLUMNS);

/** The synthesized columns' items before `exhausts_at`, which the exhaustion level selects. */
const EXHAUSTION_SYNTHESIZED_ITEMS = detectionColumnItems(
  q.cached,
  BURN_RATE_SYNTHESIZED_COLUMNS.filter((name) => name !== BURN_RATE_COLUMNS.exhaustsAt),
);

/** The exhaustion level: the synthesized row plus `exhausts_at`. */
const EXHAUSTION_LEVEL = queryTemplate(
  'statement',
  {
    from: 'statement',
    groups: { list: 'select_item' },
    exhausts_at: 'select_item',
    context: 'context',
  },
  ({ from, groups, exhausts_at, context }, tq) =>
    tq.select({
      items: [groups, VALID_ITEM, ...EXHAUSTION_SYNTHESIZED_ITEMS, exhausts_at],
      from,
      context,
    }),
);

/**
 * The outer query: the synthesized row and validity, then the machine's flag
 * columns and the key column of an alerting detection.
 */
const PROJECTION = queryTemplate(
  'statement',
  {
    from: 'statement',
    groups: { list: 'select_item' },
    flags: { list: 'select_item' },
    context: 'context',
  },
  ({ from, groups, flags, context }, tq) =>
    tq.select({ items: [groups, ...SYNTHESIZED_ITEMS, VALID_ITEM, flags], from, context }),
);

/** Which of an authored `where` and `group_by` a reading's select has. */
type ReadKind = keyof typeof READINGS;

/** The slots of a burn-rate statement over a number of readings. */
type BurnRateSlots = Readonly<Record<string, SlotType>>;
type BurnRateStatement = QueryTemplate<BurnRateSlots, SlotValue<'statement'>>;

/**
 * The slots of a burn-rate statement over `readings` readings of `kind`:
 * the context of each level (see {@link levelSlot}), the source and its
 * authored clauses, the SLI's `sli`, `good`, and `total` columns, the group
 * items of a reading, the budget terms `scale` and `remainder`, the SLO
 * window `slo_window`, and the node values of the synthesized and outer
 * levels. The reading columns, the join items and the columns each burn
 * reads are constants of the template body.
 */
function burnRateSlots(readings: number, kind: ReadKind): BurnRateSlots {
  const types: Record<string, SlotType> = {
    source: 'relation',
    sli: 'identifier',
    good: 'identifier',
    total: 'identifier',
    reading_groups: { list: 'select_item' },
    join_groups: { list: 'select_item' },
    on: 'expression',
    groups: { list: 'select_item' },
    scale: 'number',
    remainder: 'number',
    slo_window: 'number',
    flags: { list: 'select_item' },
  };
  if (kind === 'filtered' || kind === 'filteredGrouped') {
    types.where = 'expression';
  }
  if (kind === 'grouped' || kind === 'filteredGrouped') {
    types.group_by = { list: 'grouping_element' };
  }
  const levels = 4 + readings - 1 + readings;
  for (let index = 0; index < levels; index++) {
    types[levelSlot(index)] = 'context';
  }
  return types;
}

/**
 * The burn-rate statement over `readings` readings of `kind`. Its levels are
 * the projection, exhaustion, synthesized, and burns levels, then the joins,
 * outermost first, then the readings.
 */
function burnRateStatementTemplate(readings: number, kind: ReadKind): BurnRateStatement {
  return queryTemplate('statement', burnRateSlots(readings, kind), (slots, tq) => {
    const list = (name: string) => slots[name] as QuerySlotNode<readonly QuerySelectItemNode[]>;
    const identifier = (name: string) => slots[name] as QuerySlotNode<SlotValue<'identifier'>>;
    const number = (name: string) => slots[name] as QuerySlotNode<SlotValue<'number'>>;
    const aliased = (
      expression: TemplateInput<QueryExpressionNode>,
      alias: TemplateInput<QueryUnqualifiedIdentifierNode>,
    ) => tq.aliasedSelectItem(tq.selectItem(expression), alias);
    const good = identifier('good');
    const total = identifier('total');
    const readingItems = (index: number) => [
      list('reading_groups'),
      aliased(good, READING_COLUMNS[index]![0]),
      aliased(total, READING_COLUMNS[index]![1]),
      aliased(
        READING_VALID.nest({ sli: identifier('sli'), good, total }),
        READING_COLUMNS[index]![2],
      ),
    ];
    const burn = (index: number) =>
      BURN.nest({
        good: READING_COLUMNS[BURN_READINGS[index]!]![0],
        total: READING_COLUMNS[BURN_READINGS[index]!]![1],
        scale: number('scale'),
        remainder: number('remainder'),
      });
    const context = (index: number) => slots[levelSlot(index)] as QuerySlotNode<ContextSlotValue>;
    const source = slots.source as QuerySlotNode<SlotValue<'relation'>>;
    const where = slots.where as QuerySlotNode<QueryExpressionNode>;
    const groupBy = slots.group_by as QuerySlotNode<readonly QueryGroupingElementNode[]>;
    const joins = readings - 1;
    const read = (index: number): TemplateInput<SlotValue<'statement'>> => {
      const items = readingItems(index);
      const levelContext = context(readingLevel(joins, index));
      switch (kind) {
        case 'plain':
          return READINGS.plain.compose({ source, items, context: levelContext });
        case 'grouped':
          return READINGS.grouped.compose({
            source,
            items,
            group_by: groupBy,
            context: levelContext,
          });
        case 'filtered':
          return READINGS.filtered.compose({ source, items, where, context: levelContext });
        case 'filteredGrouped':
          return READINGS.filteredGrouped.compose({
            source,
            items,
            where,
            group_by: groupBy,
            context: levelContext,
          });
      }
    };
    let joined = read(0);
    for (let index = 1; index < readings; index++) {
      joined = JOINED_READINGS.compose({
        left: joined,
        right: read(index),
        groups: list('join_groups'),
        prior: LEFT_ITEMS.slice(0, index).flat(),
        next: RIGHT_ITEMS[index]!,
        on: slots.on as QuerySlotNode<QueryExpressionNode>,
        context: context(joinLevel(joins, index)),
      });
    }
    const groups = list('groups');
    const valid = Array.from({ length: readings }, (_, index): TemplateInput<QueryExpressionNode> =>
      tq.coalesceCall([READING_COLUMNS[index]![2], q.uncached.number(1)]),
    ).reduce((leftValid, rightValid) => tq.binary(leftValid, { and: {} }, rightValid));
    const burns = BURNS_LEVEL.compose({
      from: joined,
      groups,
      burns: PAIR_BURN_ALIASES.map((alias, index) => aliased(burn(index), alias)),
      slo: aliased(burn(SLO_BURN_INDEX), SLO_BURN_ALIAS),
      valid: aliased(valid, VALID_ALIAS),
      context: context(3),
    });
    const synthesized = SYNTHESIZED_LEVEL.compose({
      from: burns,
      groups,
      pairs: PAIR_ITEMS,
      value: VALUE_ITEM,
      context: context(2),
    });
    const exhaustion = EXHAUSTION_LEVEL.compose({
      from: synthesized,
      groups,
      exhausts_at: aliased(EXHAUSTS_AT.nest({ window: number('slo_window') }), EXHAUSTS_AT_ALIAS),
      context: context(1),
    });
    return PROJECTION.compose({
      from: exhaustion,
      groups,
      flags: list('flags'),
      context: context(0),
    });
  });
}

/** The values a burn-rate statement binds besides the level contexts, by slot name. */
export type BurnRateValues = Readonly<Record<string, SlotValue<SlotType>>>;

/**
 * The burn-rate statement over a number of readings of a read kind and its
 * node query, which every evaluation of the variant shares. A run passes the
 * evaluation's statement, bound once with the query's render contexts
 * ({@link burnRateSLIStatement}), and the reading levels' windows.
 */
interface BurnRateVariant {
  readonly template: BurnRateStatement;
  readonly query: StructuredNodeQueryNode<BoundStatement>;
}

/** Passes the template and the node query of `variant` to `mark`. */
function markBurnRateVariant(
  { template, query }: MarkedFields<BurnRateVariant, { template: 'mark'; query: 'mark' }>,
  mark: InternedMark,
): void {
  mark.holder(template);
  mark.node(query);
}

/** Passes the node or the nodes of each value of `values` to `mark`. */
function markBurnRateValues(values: BurnRateValues, mark: InternedMark): void {
  for (const name in values) {
    markSlotBinding(values[name], mark);
  }
}

/** The statement of a run of a burn-rate node query: the run's argument. */
function boundBurnRateStatement(
  _contexts: readonly ContextSlotValue[],
  statement: BoundStatement,
): BoundStatement {
  return statement;
}

/** The {@link BurnRateVariant} over `readings` readings of `kind`. */
function burnRateVariant(readings: number, kind: ReadKind): BurnRateVariant {
  return {
    template: burnRateStatementTemplate(readings, kind),
    query: new StructuredNodeQueryNode<BoundStatement>({
      levels: burnRateLevels(readings),
      settings: NULL_EXTENDED_JOIN_SETTINGS.settings,
      statement: boundBurnRateStatement,
    }),
  };
}

/**
 * The levels of a burn-rate statement over `readings` readings: the
 * projection, exhaustion, synthesized, and burns levels, then the joins,
 * outermost first, then the readings, whose windows each run passes.
 */
function burnRateLevels(readings: number): NodeQueryLevel[] {
  const joins = readings - 1;
  const levels: NodeQueryLevel[] = [0, 1, 2, 3].map((index) => ({
    tag: 'query',
    options: {},
    parent: index === 0 ? null : index - 1,
  }));
  for (let index = 0; index < joins; index++) {
    levels.push({ tag: 'query', options: {}, parent: 3 + index });
  }
  for (let index = 0; index < readings; index++) {
    levels.push({ tag: 'query', options: {}, parent: joinLevel(joins, Math.max(index, 1)) });
  }
  return levels;
}

/** The burn-rate variant of each read kind over {@link BURN_RATE_READING_COUNT} readings. */
const BURN_RATE_VARIANTS: Readonly<Record<ReadKind, BurnRateVariant>> = {
  plain: burnRateVariant(BURN_RATE_READING_COUNT, 'plain'),
  filtered: burnRateVariant(BURN_RATE_READING_COUNT, 'filtered'),
  grouped: burnRateVariant(BURN_RATE_READING_COUNT, 'grouped'),
  filteredGrouped: burnRateVariant(BURN_RATE_READING_COUNT, 'filteredGrouped'),
};

/** The parts of a burn-rate statement that the group dimensions of a definition fix. */
export interface BurnRateGroupParts {
  /** `coalesce(l.name, r.name) AS name` of each group dimension: a join's leading items. */
  readonly joinGroups: QueryListNode<QueryAliasedSelectItemNode>;
  /** The null-safe equality of the joined readings' group dimensions. */
  readonly joinOn: QueryExpressionNode;
  /** `name AS name` of each group dimension: the outer levels' leading items. */
  readonly groupColumns: QueryListNode<QueryAliasedSelectItemNode>;
}

/** Passes the join items, the join condition and the group items of `parts` to `mark`. */
export function markBurnRateGroupParts(
  {
    joinGroups,
    joinOn,
    groupColumns,
  }: MarkedFields<BurnRateGroupParts, { joinGroups: 'mark'; joinOn: 'mark'; groupColumns: 'mark' }>,
  mark: InternedMark,
): void {
  mark.node(joinGroups);
  mark.node(joinOn);
  mark.node(groupColumns);
}

/** The {@link BurnRateGroupParts} of the group dimensions `groupBy`, built at document parse. */
export function burnRateGroupParts(
  build: QueryBuilder,
  groupBy: readonly string[],
): BurnRateGroupParts {
  const leftGroup = groupBy.map((name) => left(build, name));
  const rightGroup = groupBy.map((name) => right(build, name));
  return {
    joinGroups: build.nodeList(
      groupBy.map((name, index) =>
        build.selectItemAs(name, build.coalesceCall([leftGroup[index]!, rightGroup[index]!])),
      ),
    ),
    joinOn: build.notDistinctAll(
      groupBy.map((_name, index) => [leftGroup[index]!, rightGroup[index]!] as const),
    ),
    groupColumns: build.nodeList(detectionColumnItems(build, groupBy)),
  };
}

/** The statement of a burn-rate evaluation: its variant and the values it binds. */
export interface BurnRateStatementArguments {
  readonly variant: BurnRateVariant;
  readonly values: BurnRateValues;
}

/** Passes the variant and the values of `statement` to `mark`. */
export function markBurnRateStatementArguments(
  {
    variant,
    values,
  }: MarkedFields<BurnRateStatementArguments, { variant: 'mark'; values: 'mark' }>,
  mark: InternedMark,
): void {
  markBurnRateVariant(variant, mark);
  markBurnRateValues(values, mark);
}

/**
 * The statement of a burn-rate evaluation, bound once with the definition
 * node and the host view's SLI: the readings, one per window under
 * `timerange.transform.window`, full-joined on the group dimensions one level
 * at a time; the burns level turning each reading into a burn multiple; the
 * synthesized level adding `value` and `budget_remaining`; the exhaustion
 * level adding `exhausts_at`; and the outer query projecting the synthesized
 * row with the machine's flag columns of `levels`, `null` for none. The
 * statement is one invocation of the module-level template of the authored
 * clauses. It requires `join_use_nulls`, so the unmatched side of each full
 * join over a source table's non-nullable columns reads NULL and `coalesce`
 * over the group dimensions picks the side that has the row.
 */
export function burnRateStatement(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  node: BurnRateDetectionNode,
  sli: SLIMeasure,
  lattice: BurnRateLattice,
  windows: readonly number[],
  levels: AlertLevelsNode | null,
): BurnRateSLIStatement {
  return burnRateSLIStatement(
    build,
    burnRateDefinitionStatement(build, detection, node, lattice, windows, levels),
    sli,
    false,
  );
}

/**
 * {@link burnRateStatement} without the SLI's count columns, which the host
 * view's measures resolve: the variant and the values the document and the
 * resolved settings fix, built with the definition node.
 */
export function burnRateDefinitionStatement(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  node: BurnRateDetectionNode,
  lattice: BurnRateLattice,
  windows: readonly number[],
  levels: AlertLevelsNode | null,
): BurnRateStatementArguments {
  const filtered = node.where !== null;
  const grouped = node.groupBy.elements.length > 0;
  const kind: ReadKind = filtered
    ? grouped
      ? 'filteredGrouped'
      : 'filtered'
    : grouped
      ? 'grouped'
      : 'plain';
  if (windows.length !== BURN_RATE_READING_COUNT) {
    throw new TypeError(
      `A burn-rate evaluation reads ${BURN_RATE_READING_COUNT} windows, not ${windows.length}.`,
    );
  }
  return {
    variant: BURN_RATE_VARIANTS[kind],
    values: burnRateValues(build, detection, node, lattice, levels),
  };
}

/** The evaluation statement of a burn-rate detection on a host and the variant whose node query runs it. */
export interface BurnRateSLIStatement {
  readonly variant: BurnRateVariant;
  /**
   * The variant's template bound with the evaluation's values and the
   * query's render contexts: an `InstanceStatement` of a kept instance node,
   * or the invocation of another node.
   */
  readonly statement: BoundStatement;
}

/**
 * `statement` with the count columns of the host view's SLI `sli`, bound
 * with `build` and the render context of each level of the variant's node
 * query, which every run binds. Built when the instance node is constructed.
 * A node that its detect step keeps across runs (`kept`) binds an
 * `InstanceStatement`, which prepares the evaluation once: each reading
 * level holds its window under a placeholder suffix of its own, and a later
 * occurrence binds the windows of its readings (`CompileReads.nested`).
 */
export function burnRateSLIStatement(
  build: QueryBuilder,
  statement: BurnRateStatementArguments,
  sli: SLIMeasure,
  kept: boolean,
): BurnRateSLIStatement {
  const { variant } = statement;
  const values: Record<string, SlotValue<SlotType>> = {
    ...statement.values,
    good: build.ident(sli.good),
    total: build.ident(sli.total),
  };
  variant.query.renderContexts.forEach((context, index) => {
    values[levelSlot(index)] = context;
  });
  return { variant, statement: statementOf(build.bind(variant.template, values), kept) };
}

/** A reading level's options: its window `windowMs`, bounded by `lookbackLimitMs`, or unbounded for `null`. */
function readingOptions(windowMs: number, lookbackLimitMs: number | null): QueryLevelOptions {
  return {
    transform: {
      window: { value: Math.min(windowMs, lookbackLimitMs ?? windowMs), unit: 'milliseconds' },
    },
  };
}

/**
 * The burn-rate evaluation of `statement` over the reading `windows`
 * ({@link burnRateEvaluationWindows}), with unbounded reading windows: a run
 * of the variant's module-level node query with the bound statement. A run
 * with a lookback limit passes the bounded readings' level options
 * ({@link burnRateRun}).
 */
export function burnRateQuery(
  statement: BurnRateSLIStatement,
  windows: readonly number[],
): NodeQueryRun<BoundStatement> {
  return burnRateWindowsRun(statement.variant.query, statement.statement, windows, null);
}

/**
 * A run of the burn-rate evaluation `evaluation` over `windows` with each
 * reading's window bounded by `lookbackLimitMs`. The levels before the
 * readings keep their own options.
 */
export function burnRateRun(
  evaluation: NodeQueryRun<BoundStatement>,
  windows: readonly number[],
  lookbackLimitMs: number,
): NodeQueryRun<BoundStatement> {
  return burnRateWindowsRun(evaluation.query, evaluation.arguments, windows, lookbackLimitMs);
}

/** A run of `query` with `statement` whose reading levels read `windows` bounded by `lookbackLimitMs`. */
function burnRateWindowsRun(
  query: StructuredNodeQueryNode<BoundStatement>,
  statement: BoundStatement,
  windows: readonly number[],
  lookbackLimitMs: number | null,
): NodeQueryRun<BoundStatement> {
  const leading = query.queryLevels.length - windows.length;
  const options = new Array<QueryLevelOptions | undefined>(leading).fill(undefined);
  for (const windowMs of windows) {
    options.push(readingOptions(windowMs, lookbackLimitMs));
  }
  return { query, options, arguments: statement };
}

/**
 * The values the statement binds besides the level contexts and the SLI's
 * count columns, by slot name: the definition's group dimensions and
 * clauses, the SLI column, and the budget terms and the SLO window. The
 * budget terms and the SLO window are literal
 * slot values, so evaluations that differ in their objective and window
 * share one statement.
 */
function burnRateValues(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  node: BurnRateDetectionNode,
  lattice: BurnRateLattice,
  levels: AlertLevelsNode | null,
): Record<string, SlotValue<SlotType>> {
  const where = node.where ?? undefined;
  const grouping: readonly QueryGroupingElementNode[] = node.groupBy.elements;
  const { scale, remainder } = budgetTerms(detection.objective);
  return {
    source: node.table,
    sli: build.ident(detection.sli),
    reading_groups: node.groupBy.items,
    join_groups: node.joinGroups,
    on: node.joinOn,
    groups: node.groupColumns,
    scale: build.number(scale),
    remainder: build.number(remainder),
    slo_window: build.number(lattice.windowMs),
    flags: levels === null ? [] : [...levels.flagItems, node.groupBy.alert.keyItem],
    ...(where !== undefined && { where }),
    ...(grouping.length > 0 && { group_by: grouping }),
  };
}

/** The name of the slot of the context of level `index`. */
function levelSlot(index: number): string {
  return `level_${index}`;
}

/** The level of the join that adds reading `index`, or of the burns level for a single reading. */
function joinLevel(joins: number, index: number): number {
  return joins === 0 ? 3 : 3 + joins - index + 1;
}

/** The level of reading `index`. */
function readingLevel(joins: number, index: number): number {
  return 4 + joins + index;
}

/**
 * `100 - objective` as two exact integers: `scale` is `100 × 10^d` and
 * `remainder` is `(100 - objective) × 10^d`, with `d` the objective's
 * decimal digits, so `bad × scale / (total × remainder)` is the burn
 * without a Float64 subtraction of the objective (`100 - 99.3` rounds to
 * `0.7000000000000028`, and a reading exactly at a factor then misses it).
 * An objective in exponent notation keeps the float spelling.
 */
export function budgetTerms(objective: number): { scale: number; remainder: number } {
  const text = String(objective);
  if (/e/i.test(text)) {
    return { scale: 100, remainder: 100 - objective };
  }
  const [whole = '0', fraction = ''] = text.split('.');
  const scale = 100 * 10 ** fraction.length;
  return { scale, remainder: scale - Number(whole + fraction) };
}
