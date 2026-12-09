import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { FALSE, TRUE } from '@noemata/sql/query_literals.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryBuilder,
  type QueryExpressionNode,
  type QuerySelectItemNode,
} from '@noemata/sql/query_node.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import type { TemplateValues } from '@noemata/sql/query_template_slot.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  boundStatementQuery,
  NODE_QUERY_SOURCE_RELATION,
  singleLevelQuery,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { statementOf } from '../../db/instance_statement.ts';
import type { AlertPersistenceGate } from './alert_config.ts';
import { detectionColumnItem, detectionColumnItems } from './detection_column_items.ts';
import { NULL_EXTENDED_JOIN_SETTINGS } from './detection_query.ts';
import type { SourceProjection } from './detection_source_values.ts';
import { IDENTITY_COLUMNS, seenTime } from './identity_evaluation.ts';
import { SEEN_INTERNAL_COLUMNS, SEEN_STATE_COLUMNS } from './seen_state.ts';

export interface SeenAdvanceConfig {
  /**
   * How long an absent identity stays tracked: `remember` for appears,
   * `forget` for disappears. Occurrences count misses; a duration is judged
   * against the last present occurrence's timestamp.
   */
  horizon: AlertPersistenceGate;
  /** The appears consecutive-sightings debounce; `{ occurrences: 1 }` when the variant has none. */
  debounce: AlertPersistenceGate;
  /**
   * What a missed occurrence does to the presence counters while the
   * identity stays tracked: `resolve` resets them, `hold` freezes them so
   * the debounce survives a gap (the gap itself accrues no elapsed time
   * either way).
   */
  noData: 'resolve' | 'hold';
}

export type SeenVariant = 'appears' | 'disappears';

const SIGHTINGS = 's';
const PRIOR = 'p';
/** The identifier the advance query reads the carried set under, as the structured query walk names a join's `from`. */
const PRIOR_SOURCE = '__inline_full_join_from';
/** The relation of the carried seen set, the statement's external table under {@link PRIOR_SOURCE}. */
const PRIOR_RELATION = q.cached.ident(PRIOR_SOURCE);

/** The sightings' column `name`. */
const sightingColumn = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([SIGHTINGS, name]);
/** The carried set's column `name`. */
const priorColumn = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident([PRIOR, name]);
/** The value of an identity column: the sighting's, else the carried one. */
const groupValue = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.coalesceCall([sightingColumn(build, name), priorColumn(build, name)]);
/** `node` as a double counter under `name`. */
const counterItem = (
  build: QueryBuilder,
  name: string,
  node: QueryExpressionNode,
): QuerySelectItemNode => build.selectItemAs(name, build.cast(node, 'float64'));

const PRESENT = q.cached.isNull(sightingColumn(q.cached, SEEN_INTERNAL_COLUMNS.present), {
  negated: true,
});
const KNOWN = q.cached.isNull(priorColumn(q.cached, SEEN_STATE_COLUMNS.lastPresentOccurrenceMs), {
  negated: true,
});
const PRIOR_COUNT = q.cached.coalesceCall([
  priorColumn(q.cached, SEEN_STATE_COLUMNS.presentCount),
  q.cached.number(0),
]);
const PRIOR_ELAPSED = q.cached.coalesceCall([
  priorColumn(q.cached, SEEN_STATE_COLUMNS.presentElapsedMs),
  q.cached.number(0),
]);
const PRIOR_MISSES = q.cached.coalesceCall([
  priorColumn(q.cached, SEEN_STATE_COLUMNS.misses),
  q.cached.number(0),
]);
const PRIOR_LAST_PRESENT = priorColumn(q.cached, SEEN_STATE_COLUMNS.lastPresentOccurrenceMs);
const RECORDED_BEFORE = q.cached.coalesceCall([
  priorColumn(q.cached, SEEN_STATE_COLUMNS.recorded),
  FALSE,
]);
// A gap accrues no elapsed time: only a consecutively-present occurrence
// adds its delta, matching the alert machine's held-span exclusion.
const CONSECUTIVE = q.cached.and([
  KNOWN,
  q.cached.binary(
    priorColumn(q.cached, SEEN_STATE_COLUMNS.misses),
    { equal: {} },
    q.cached.number(0),
  ),
]);
const NEXT_MISSES = q.cached.when(
  [{ when: PRESENT, then: q.cached.number(0) }],
  q.cached.binary(PRIOR_MISSES, { add: {} }, q.cached.number(1)),
);
// Convert carried times to DateTime64 so each CASE has one type. ClickHouse
// returns Variant when CASE branches have no common type, and later statements
// cannot read Variant results.
const FIRST_SEEN_ITEM = q.cached.selectItemAs(
  SEEN_STATE_COLUMNS.firstSeen,
  q.cached.when(
    [
      {
        when: KNOWN,
        then: seenTime(q.cached, priorColumn(q.cached, SEEN_STATE_COLUMNS.firstSeen)),
      },
    ],
    sightingColumn(q.cached, IDENTITY_COLUMNS.firstSeen),
  ),
);
const LAST_SEEN_ITEM = q.cached.selectItemAs(
  SEEN_STATE_COLUMNS.lastSeen,
  q.cached.when(
    [{ when: PRESENT, then: sightingColumn(q.cached, IDENTITY_COLUMNS.lastSeen) }],
    seenTime(q.cached, priorColumn(q.cached, SEEN_STATE_COLUMNS.lastSeen)),
  ),
);
const MISSES_ITEM = counterItem(q.cached, SEEN_STATE_COLUMNS.misses, NEXT_MISSES);
/** The counters of a seeded identity: one sighting, no elapsed time, no misses. */
const SEED_COUNTER_ITEMS = [
  counterItem(q.cached, SEEN_STATE_COLUMNS.presentCount, q.uncached.number(1)),
  counterItem(q.cached, SEEN_STATE_COLUMNS.presentElapsedMs, q.uncached.number(0)),
  counterItem(q.cached, SEEN_STATE_COLUMNS.misses, q.uncached.number(0)),
];

/**
 * The parameter the seed and advance statements read the occurrence end
 * from, in milliseconds, so one statement serves every occurrence.
 */
export const SEEN_OCCURRENCE_PARAMETER = '_seen_occurrence_ms';

/**
 * The parameters the advance statement reads the debounce and horizon
 * thresholds from: an occurrence gate's count, or a duration gate's
 * milliseconds ({@link seenGateThreshold}).
 */
export const SEEN_GATE_PARAMETERS = {
  debounce: '_seen_debounce',
  horizon: '_seen_horizon',
} as const;

/**
 * The placeholder of {@link SEEN_OCCURRENCE_PARAMETER}. It is a `Float64`,
 * the type every reader computes with, so every occurrence gives the
 * parameter one type.
 */
const OCCURRENCE_MS = q.cached.placeholder(SEEN_OCCURRENCE_PARAMETER, 'float64');

/**
 * The placeholders of {@link SEEN_GATE_PARAMETERS}. They are `Float64`, the
 * type of the progress each gate compares them with, so every threshold
 * gives its parameter one type.
 */
const GATE_THRESHOLDS = {
  debounce: q.cached.placeholder(SEEN_GATE_PARAMETERS.debounce, 'float64'),
  horizon: q.cached.placeholder(SEEN_GATE_PARAMETERS.horizon, 'float64'),
} as const;

/**
 * The presence counters' elapsed accrual at the occurrence ending at `ms`.
 * An absent identity keeps its accrual under `hold` and reads 0 otherwise.
 */
const NEXT_ELAPSED = queryTemplate({ ms: 'expression', hold: 'bool' }, ({ ms, hold }, tq) =>
  tq.case({
    branches: [
      {
        when: PRESENT,
        then: tq.binary(
          PRIOR_ELAPSED,
          { add: {} },
          tq.case({
            branches: [
              { when: CONSECUTIVE, then: tq.binary(ms, { subtract: {} }, PRIOR_LAST_PRESENT) },
            ],
            else: q.uncached.number(0),
          }),
        ),
      },
      { when: hold, then: PRIOR_ELAPSED },
    ],
    else: q.uncached.number(0),
  }),
);

// Both branches are Float64: the occurrence end `ms` and `p.last_present`.
const NEXT_LAST_PRESENT = queryTemplate({ ms: 'expression' }, ({ ms }, tq) =>
  tq.case({ branches: [{ when: PRESENT, then: ms }], else: PRIOR_LAST_PRESENT }),
);

/**
 * The next presence count: a missed occurrence freezes it under `hold` and
 * resets it otherwise.
 */
const NEXT_COUNT = queryTemplate({ hold: 'bool' }, ({ hold }, tq) =>
  tq.case({
    branches: [
      { when: PRESENT, then: q.uncached.binary(PRIOR_COUNT, { add: {} }, q.uncached.number(1)) },
      { when: hold, then: PRIOR_COUNT },
    ],
    else: q.uncached.number(0),
  }),
);

/**
 * Whether a gate is reached: the progress of its kind, the elapsed `duration`
 * progress when `duration` is true and the `occurrences` progress otherwise,
 * against `threshold`.
 */
const GATE_REACHED = queryTemplate(
  {
    duration: 'bool',
    elapsed: 'expression',
    occurrences: 'expression',
    threshold: 'expression',
  },
  ({ duration, elapsed, occurrences, threshold }, tq) =>
    tq.binary(
      tq.case({ branches: [{ when: duration, then: elapsed }], else: occurrences }),
      { greater_than_or_equal: {} },
      threshold,
    ),
);

/** A present identity whose appearance is not yet recorded and passes the debounce. */
const APPEARED = queryTemplate({ debounced: 'expression' }, ({ debounced }, tq) =>
  tq.binary(
    tq.binary(PRESENT, { and: {} }, q.uncached.not(RECORDED_BEFORE)),
    { and: {} },
    debounced,
  ),
);

/**
 * The first-run seed over the sightings: every sighted identity is a
 * concluded appearance (`recorded`) present at the occurrence end
 * ({@link SEEN_OCCURRENCE_PARAMETER}), and no row is flagged for output.
 */
const SEEN_SEED = queryTemplate(
  'statement',
  { columns: { list: 'select_item' }, context: 'context' },
  ({ columns, context }, tq) =>
    tq.select({
      items: [
        columns,
        q.uncached.selectItemAs(
          SEEN_STATE_COLUMNS.firstSeen,
          q.uncached.ident(IDENTITY_COLUMNS.firstSeen),
        ),
        q.uncached.selectItemAs(
          SEEN_STATE_COLUMNS.lastSeen,
          q.uncached.ident(IDENTITY_COLUMNS.lastSeen),
        ),
        q.uncached.selectItemAs(SEEN_STATE_COLUMNS.lastPresentOccurrenceMs, OCCURRENCE_MS),
        ...SEED_COUNTER_ITEMS,
        q.uncached.selectItemAs(SEEN_STATE_COLUMNS.recorded, TRUE),
        q.uncached.selectItemAs(SEEN_INTERNAL_COLUMNS.output, FALSE),
      ],
      from: NODE_QUERY_SOURCE_RELATION,
      context,
    }),
);

/**
 * One occurrence of the seen set: the sightings (`s`) full-join the carried
 * identities (`p`) on the group dimensions, each counter advances, and the
 * `where` drops an absent identity past the horizon.
 */
const SEEN_ADVANCE = queryTemplate(
  'statement',
  {
    columns: { list: 'select_item' },
    last_present: 'expression',
    count: 'expression',
    elapsed: 'expression',
    appeared: 'expression',
    output: 'expression',
    past_horizon: 'expression',
    on: 'expression',
    context: 'context',
  },
  ({ columns, last_present, count, elapsed, appeared, output, past_horizon, on, context }, tq) =>
    tq.select({
      items: [
        columns,
        FIRST_SEEN_ITEM,
        LAST_SEEN_ITEM,
        tq.aliasedSelectItem(
          tq.selectItem(tq.cast(last_present, 'float64')),
          q.uncached.unqualifiedIdentifier(SEEN_STATE_COLUMNS.lastPresentOccurrenceMs),
        ),
        tq.aliasedSelectItem(
          tq.selectItem(tq.cast(count, 'float64')),
          q.uncached.unqualifiedIdentifier(SEEN_STATE_COLUMNS.presentCount),
        ),
        tq.aliasedSelectItem(
          tq.selectItem(tq.cast(elapsed, 'float64')),
          q.uncached.unqualifiedIdentifier(SEEN_STATE_COLUMNS.presentElapsedMs),
        ),
        MISSES_ITEM,
        tq.aliasedSelectItem(
          tq.selectItem(tq.binary(RECORDED_BEFORE, { or: {} }, appeared)),
          q.uncached.unqualifiedIdentifier(SEEN_STATE_COLUMNS.recorded),
        ),
        tq.aliasedSelectItem(
          tq.selectItem(output),
          q.uncached.unqualifiedIdentifier(SEEN_INTERNAL_COLUMNS.output),
        ),
      ],
      from: tq.join({
        full: {
          left: q.uncached.aliasedRelation(
            NODE_QUERY_SOURCE_RELATION,
            q.uncached.unqualifiedIdentifier(SIGHTINGS),
          ),
          right: q.uncached.aliasedRelation(
            PRIOR_RELATION,
            q.uncached.unqualifiedIdentifier(PRIOR),
          ),
          condition: { on },
        },
      }),
      where: tq.binary(PRESENT, { or: {} }, tq.unary({ not: {} }, past_horizon)),
      context,
    }),
);

/**
 * The slots of the advance statement: the root level's context, the
 * identity columns, and the join condition. The Boolean slots
 * `debounce_duration` and `horizon_duration` say whether the debounce and
 * the horizon are durations, and `hold` is whether `no_data` holds the
 * presence counters. The statement reads the occurrence end from
 * {@link SEEN_OCCURRENCE_PARAMETER} and the thresholds from
 * {@link SEEN_GATE_PARAMETERS}.
 */
const ADVANCE_SLOTS = {
  context: 'context',
  columns: { list: 'select_item' },
  debounce_duration: 'bool',
  horizon_duration: 'bool',
  hold: 'bool',
  on: 'expression',
} as const;

/** How a debounce or horizon is reached: after a number of occurrences or after a duration. */
type GateKind = 'occurrences' | 'duration';

/** The advance template of `variant`, which every seen set of the variant binds. */
function advanceTemplate(variant: SeenVariant) {
  return queryTemplate('statement', ADVANCE_SLOTS, (slots, tq) => {
    const { context, hold } = slots;
    const ms = OCCURRENCE_MS;
    const count = NEXT_COUNT.compose({ hold });
    const elapsed = NEXT_ELAPSED.compose({ ms, hold });
    const lastPresent = NEXT_LAST_PRESENT.compose({ ms });
    const appeared = APPEARED.compose({
      debounced: GATE_REACHED.compose({
        duration: slots.debounce_duration,
        elapsed,
        occurrences: count,
        threshold: GATE_THRESHOLDS.debounce,
      }),
    });
    return SEEN_ADVANCE.compose({
      columns: slots.columns,
      last_present: lastPresent,
      count,
      elapsed,
      appeared,
      output: variant === 'appears' ? appeared : TRUE,
      past_horizon: GATE_REACHED.compose({
        duration: slots.horizon_duration,
        elapsed: tq.binary(ms, { subtract: {} }, lastPresent),
        occurrences: NEXT_MISSES,
        threshold: GATE_THRESHOLDS.horizon,
      }),
      on: slots.on,
      context,
    });
  });
}

/** The advance statement of each variant. */
const SEEN_ADVANCE_STATEMENTS = {
  appears: advanceTemplate('appears'),
  disappears: advanceTemplate('disappears'),
};

/**
 * The advance statement of `variant` for a debounce and horizon of the given
 * kinds and the `no_data` setting: the variant's template, and the gate
 * kinds and `no_data` as the Boolean literals it binds.
 */
function seenAdvance(
  debounce: GateKind,
  horizon: GateKind,
  noData: SeenAdvanceConfig['noData'],
  variant: SeenVariant,
) {
  return {
    template: SEEN_ADVANCE_STATEMENTS[variant],
    gates: {
      debounce_duration: debounce === 'duration' ? TRUE : FALSE,
      horizon_duration: horizon === 'duration' ? TRUE : FALSE,
      hold: noData === 'hold' ? TRUE : FALSE,
    },
  };
}

export type SeenAdvance = ReturnType<typeof seenAdvance>;

/** Passes the template and the gate literals of `advance` to `mark`. */
export function markSeenAdvance(
  { template, gates }: MarkedFields<SeenAdvance, { template: 'mark'; gates: 'mark' }>,
  mark: InternedMark,
): void {
  mark.holder(template);
  mark.node(gates.debounce_duration);
  mark.node(gates.horizon_duration);
  mark.node(gates.hold);
}
type NoDataAdvances = Record<SeenAdvanceConfig['noData'], SeenAdvance>;

/** The advance statement of each variant, by the kinds of its debounce and horizon and its `no_data`. */
const SEEN_ADVANCES = Object.fromEntries(
  (['appears', 'disappears'] as const).map((variant) => {
    const advances = (debounce: GateKind, horizon: GateKind): NoDataAdvances => ({
      resolve: seenAdvance(debounce, horizon, 'resolve', variant),
      hold: seenAdvance(debounce, horizon, 'hold', variant),
    });
    return [
      variant,
      {
        occurrences: {
          occurrences: advances('occurrences', 'occurrences'),
          duration: advances('occurrences', 'duration'),
        },
        duration: {
          occurrences: advances('duration', 'occurrences'),
          duration: advances('duration', 'duration'),
        },
      },
    ];
  }),
) as Record<SeenVariant, Record<GateKind, Record<GateKind, NoDataAdvances>>>;

/** The parts of a seen set's statements that the group dimensions of a definition fix. */
export interface SeenGroupParts {
  /** `name AS name` of each group dimension: the seed's and the output's leading items. */
  readonly groupColumns: QueryListNode<QueryAliasedSelectItemNode>;
  /** `coalesce(s.name, p.name) AS name` of each group dimension: the advance's leading items. */
  readonly advanceGroups: QueryListNode<QueryAliasedSelectItemNode>;
  /** The null-safe equality of the sightings' and the carried set's group dimensions. */
  readonly advanceOn: QueryExpressionNode;
}

/** Passes the group items, the advance items and the advance condition of `parts` to `mark`. */
export function markSeenGroupParts(
  {
    groupColumns,
    advanceGroups,
    advanceOn,
  }: MarkedFields<
    SeenGroupParts,
    { groupColumns: 'mark'; advanceGroups: 'mark'; advanceOn: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.node(groupColumns);
  mark.node(advanceGroups);
  mark.node(advanceOn);
}

/** The {@link SeenGroupParts} of the group dimensions `groupBy`, built at document parse. */
export function seenGroupParts(build: QueryBuilder, groupBy: readonly string[]): SeenGroupParts {
  return {
    groupColumns: build.nodeList(detectionColumnItems(build, groupBy)),
    advanceGroups: build.nodeList(
      groupBy.map((name) => build.selectItemAs(name, groupValue(build, name))),
    ),
    advanceOn: build.notDistinctAll(
      groupBy.map((name) => [sightingColumn(build, name), priorColumn(build, name)] as const),
    ),
  };
}

/**
 * The seed and advance statements of a seen set, which the seen instance
 * node exposes to the `@expr/seen` step.
 */
export interface SeenStatements {
  /** The first-run seed for the occurrence ending at `occurrenceMs`, over the sightings. */
  seed(occurrenceMs: number): NodeQueryRun<SeenSeedBinding>;
  /** The seen set advanced over the sightings at the occurrence ending at `occurrenceMs`. */
  advance(occurrenceMs: number, carried: AbstractExpression): NodeQueryRun<SeenAdvanceBinding>;
}

/**
 * The seed's items: the group dimensions, then the projected source values,
 * each under its name.
 */
export function seenSeedColumns(
  build: QueryBuilder,
  group: SeenGroupParts,
  projections: readonly SourceProjection[],
): QueryListNode<QueryAliasedSelectItemNode> {
  return group.groupColumns.concat(
    ...projections.map(({ name }) => detectionColumnItem(build, name)),
  );
}

/**
 * The advance's identity columns: the group dimensions, then the projected
 * source values. A carried projection is stored with the identity, and an
 * absent identity reads the stored value; the rest read the sighting only.
 */
export function seenAdvanceColumns(
  build: QueryBuilder,
  group: SeenGroupParts,
  projections: readonly SourceProjection[],
): QueryListNode<QueryAliasedSelectItemNode> {
  return group.advanceGroups.concat(
    ...projections.map(({ name, carried }) =>
      build.selectItemAs(name, carried ? groupValue(build, name) : sightingColumn(build, name)),
    ),
  );
}

/** The advance statement template of `variant` under `config`. */
export function seenAdvanceTemplate(variant: SeenVariant, config: SeenAdvanceConfig): SeenAdvance {
  return SEEN_ADVANCES[variant][gateKind(config.debounce)][gateKind(config.horizon)][config.noData];
}

/** The count of an occurrence gate, or the milliseconds of a duration gate. */
export function seenGateThreshold(gate: AlertPersistenceGate): number {
  return 'occurrences' in gate ? gate.occurrences : gate.durationMs;
}

/**
 * The thresholds of a seen set's debounce and horizon
 * ({@link seenGateThreshold}), which an advance run passes as the
 * {@link SEEN_GATE_PARAMETERS}.
 */
export interface SeenGateThresholds {
  readonly debounce: number;
  readonly horizon: number;
}

/** The arguments of one seed run: the seed's items and the occurrence end. */
export interface SeenSeedBinding {
  readonly columns: QueryListNode<QueryAliasedSelectItemNode>;
  readonly occurrenceMs: number;
}

/**
 * The first-run seed over the sightings, which every seen set shares. A
 * run passes the occurrence end as {@link SEEN_OCCURRENCE_PARAMETER}.
 */
const SEEN_SEED_QUERY = singleLevelQuery<SeenSeedBinding>(
  (context, { columns }) => SEEN_SEED.bind({ columns, context }),
  { parameters: ({ occurrenceMs }) => ({ [SEEN_OCCURRENCE_PARAMETER]: occurrenceMs }) },
);

/** The columns the advance selects as not nullable: the counters, which it casts from `coalesce` over the carried set. */
const ADVANCE_COUNTER_COLUMNS: readonly string[] = [
  SEEN_STATE_COLUMNS.lastPresentOccurrenceMs,
  SEEN_STATE_COLUMNS.presentCount,
  SEEN_STATE_COLUMNS.presentElapsedMs,
  SEEN_STATE_COLUMNS.misses,
];

/**
 * The seed's rows `seed` with the field nullability of the advance's rows
 * of `variant`, so the statements that read the seen set read one schema at
 * the first occurrence and at later ones. The advance reads the identity
 * columns, `first_seen`, `last_seen` and `recorded` through the full join,
 * so they are nullable; the counters are not, and neither is the output
 * flag of `disappears`, the constant `true`. Throws a `TypeError` for a
 * seed with a null counter.
 */
export function seenSeedRows(seed: Table, variant: SeenVariant): Table {
  const notNull = new Set(ADVANCE_COUNTER_COLUMNS);
  if (variant === 'disappears') {
    notNull.add(SEEN_INTERNAL_COLUMNS.output);
  }
  return seed.withNullability(
    Object.fromEntries(seed.names.map((name) => [name, !notNull.has(name)])),
  );
}

/** A run of the seed with the items `columns` at the occurrence ending at `occurrenceMs`. */
export function seenSeedRun(
  columns: QueryListNode<QueryAliasedSelectItemNode>,
  occurrenceMs: number,
): NodeQueryRun<SeenSeedBinding> {
  return { query: SEEN_SEED_QUERY, arguments: { columns, occurrenceMs } };
}

/** The values of a seen set's advance besides the context and the gate kinds. */
export type SeenAdvanceValues = Omit<
  TemplateValues<typeof ADVANCE_SLOTS>,
  'context' | 'debounce_duration' | 'horizon_duration' | 'hold'
>;

/**
 * The node query of the advance statements, which every seen set shares: a
 * run passes the statement of its instance node, the occurrence end and the
 * gate thresholds, which the statement reads from
 * {@link SEEN_OCCURRENCE_PARAMETER} and {@link SEEN_GATE_PARAMETERS}.
 */
const SEEN_ADVANCE_QUERY = singleLevelQuery<SeenAdvanceBinding>(
  (_context, { statement }) => statement,
  {
    settings: NULL_EXTENDED_JOIN_SETTINGS.settings,
    parameters: ({ occurrenceMs, thresholds }) => ({
      [SEEN_OCCURRENCE_PARAMETER]: occurrenceMs,
      [SEEN_GATE_PARAMETERS.debounce]: thresholds.debounce,
      [SEEN_GATE_PARAMETERS.horizon]: thresholds.horizon,
    }),
  },
);

/**
 * The advance statement of `advance` over the instance's `values`, bound
 * once with `build` and the root render context of the advance node query.
 * A kept instance node (`kept`) binds an `InstanceStatement`, which plans
 * later occurrences from its prepared form.
 */
export function seenAdvanceStatement(
  build: QueryBuilder,
  advance: SeenAdvance,
  values: SeenAdvanceValues,
  kept: boolean,
): BoundStatement {
  const statement = build.bind(advance.template, {
    context: SEEN_ADVANCE_QUERY.renderContexts[0],
    columns: values.columns,
    on: values.on,
    debounce_duration: advance.gates.debounce_duration,
    horizon_duration: advance.gates.horizon_duration,
    hold: advance.gates.hold,
  });
  return statementOf(statement, kept);
}

/**
 * The arguments of one advance run: the instance's statement, the
 * occurrence end and the instance's gate thresholds.
 */
export interface SeenAdvanceBinding {
  readonly statement: BoundStatement;
  readonly occurrenceMs: number;
  readonly thresholds: SeenGateThresholds;
}

/**
 * A run of the seen set advanced over the sightings from the carried set
 * `carried` at the occurrence ending at `occurrenceMs`: the advance
 * `statement` of the instance node ({@link seenAdvanceStatement}) with the
 * instance's gate `thresholds`.
 */
export function seenAdvanceRun(
  statement: BoundStatement,
  thresholds: SeenGateThresholds,
  occurrenceMs: number,
  carried: AbstractExpression,
): NodeQueryRun<SeenAdvanceBinding> {
  return {
    query: SEEN_ADVANCE_QUERY,
    tables: [[PRIOR_SOURCE, carried]],
    arguments: { statement, occurrenceMs, thresholds },
  };
}

function gateKind(gate: AlertPersistenceGate): GateKind {
  return 'occurrences' in gate ? 'occurrences' : 'duration';
}

/** The output rows that select the flagged identities, projected to their columns. */
const IDENTITY_OUTPUT = queryTemplate(
  'statement',
  { items: { list: 'select_item' }, context: 'context' },
  ({ items, context }, tq) =>
    tq.select({
      items,
      from: NODE_QUERY_SOURCE_RELATION,
      where: q.uncached.binary(q.uncached.ident(SEEN_INTERNAL_COLUMNS.output), { equal: {} }, TRUE),
      context,
    }),
);

/** The output rows of the flagged identities, which every seen set shares; a run passes its bound statement. */
const IDENTITY_OUTPUT_QUERY = boundStatementQuery();

/**
 * Selects the flagged identities with `columns`, the seed's items, and the
 * output columns the level predicates and records read. The statement is
 * equal for every run, so it is bound once with `build`, the builders of the
 * instance node; a kept instance node (`kept`) binds an `InstanceStatement`.
 */
export function identityOutputRun(
  build: QueryBuilder,
  variant: SeenVariant,
  columns: QueryListNode<QueryAliasedSelectItemNode>,
  kept: boolean,
): NodeQueryRun<BoundStatement> {
  const statement = build.bind(IDENTITY_OUTPUT, {
    items: build.nodeList([...columns.body, ...IDENTITY_OUTPUT_COLUMNS[variant]]),
    context: IDENTITY_OUTPUT_QUERY.renderContexts[0],
  });
  return { query: IDENTITY_OUTPUT_QUERY, arguments: statementOf(statement, kept) };
}

/** The output columns each variant reads from the seen set's state columns. */
const IDENTITY_OUTPUT_COLUMNS: Readonly<
  Record<SeenVariant, readonly QueryAliasedSelectItemNode[]>
> = {
  appears: [
    q.cached.selectItemAs(IDENTITY_COLUMNS.firstSeen, q.cached.ident(SEEN_STATE_COLUMNS.firstSeen)),
    q.cached.selectItemAs(IDENTITY_COLUMNS.lastSeen, q.cached.ident(SEEN_STATE_COLUMNS.lastSeen)),
  ],
  disappears: [
    q.cached.selectItemAs(IDENTITY_COLUMNS.misses, q.cached.ident(SEEN_STATE_COLUMNS.misses)),
    q.cached.selectItemAs(IDENTITY_COLUMNS.lastSeenAt, q.cached.ident(SEEN_STATE_COLUMNS.lastSeen)),
  ],
};
