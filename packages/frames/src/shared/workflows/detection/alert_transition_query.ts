import type { InternedHolder, InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { EMPTY_STRING, FALSE, NULL, TRUE } from '@noemata/sql/query_literals.ts';
import {
  q,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryQueryExpressionNode,
  type QueryRelationNode,
  type QuerySelectListItemNode,
} from '@noemata/sql/query_node.ts';
import { QueryInvocationNode, type InvocationParts } from '@noemata/sql/query_invocation_node.ts';
import type { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import {
  queryTemplate,
  type QueryTemplate,
  type TemplateQueryFactories,
} from '@noemata/sql/query_template.ts';
import type {
  SlotBinding,
  SlotTypes,
  SlotValue,
  TemplateInput,
  TemplateSlots,
} from '@noemata/sql/query_template_slot.ts';
import {
  ALERT_LEVEL_SEVERITY,
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { InstanceStatement, markStatement, statementOf } from '../../db/instance_statement.ts';
import { ALERT_ATTRIBUTES } from '../records/record_attributes.ts';
import {
  NODE_QUERY_SOURCE,
  singleLevelQuery,
  type NodeQueryRun,
  type StructuredNodeQueryNode,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import type { DetectionGroupIdentity } from './detection_record.ts';
import {
  ALERT_ADVANCE_COLUMNS,
  ALERT_CONDITION_COLUMNS,
  ALERT_JOIN_COLUMNS,
  ALERT_PRESENT_COLUMN,
  ALERT_TRANSITION_COLUMNS,
  alertPriorColumn,
} from './alert_columns.ts';
import type {
  AlertMachineConfig,
  AlertOccurrence,
  AlertPersistenceGate,
  AlertRetireReason,
} from './alert_config.ts';
import {
  CONDITION_KIND_LITERALS,
  LEVEL_COMPARATORS,
  LEVEL_LITERALS,
  LEVEL_TEXT_SLOTS,
  levelCase,
  levelComparatorParameters,
  levelTextValues,
  type LevelConditionKind,
} from './alert_level_case.ts';
import {
  computedFlagsEvaluation,
  EVALUATION_RELATION,
  JOIN_LIMIT_SLOTS,
  JOIN_QUERIES,
  JOIN_SLOTS,
  levelRank,
  PRIOR_SOURCE,
  alertLimitParameters,
  type AlertJoinArguments,
} from './alert_query.ts';
import { ALERT_HISTORY_LENGTH, ALERT_KEY_COLUMN, ALERT_STATE_COLUMNS } from './alert_state.ts';
import { DETECTION_KIND_COLUMN, DETECTION_LEVEL_COLUMN } from './detection_columns.ts';
import { NULL_EXTENDED_JOIN_SETTINGS, selectItemName } from './detection_query.ts';

/**
 * The step an instance takes this occurrence, the one value the state and
 * record columns branch on:
 *
 * - `hold`: absent under `no_data: hold` with machine state — everything
 *   freezes and a null reading joins the history;
 * - `idle`: quiet with no verdict, or a new instance the `limit` turned
 *   away — no accrual, retained only while present;
 * - `fire` / `accrue_up`: a quiet instance whose verdict satisfies the
 *   `for.up` gate, or accrues towards it;
 * - `firing`: a firing instance with a verdict — its level follows the
 *   verdict at once, an escalation or de-escalation when the rank changed;
 * - `resolve` / `accrue_down`: a firing instance without a verdict whose
 *   `for.down` gate is satisfied, or accrues towards it;
 * - `retire`: a firing instance in a retirement run, which closes it
 *   without evaluating it.
 */
type AlertStep =
  'hold' | 'idle' | 'fire' | 'accrue_up' | 'firing' | 'resolve' | 'accrue_down' | 'retire';

const present = q.cached.isNotNull(q.cached.ident(ALERT_PRESENT_COLUMN));
const evaluated = q.cached.ident(ALERT_JOIN_COLUMNS.evaluated);
/** The carried state's column `name` in the join's rows. */
const prior = (build: QueryBuilder, name: string): QueryExpressionNode =>
  build.ident(alertPriorColumn(name));
const priorLevel = prior(q.cached, ALERT_STATE_COLUMNS.level);
const priorGate = prior(q.cached, ALERT_STATE_COLUMNS.gateOccurrences);
const priorElapsed = prior(q.cached, ALERT_STATE_COLUMNS.gateElapsedMs);
const priorFiredAt = prior(q.cached, ALERT_STATE_COLUMNS.firedAt);
const priorLevelSince = prior(q.cached, ALERT_STATE_COLUMNS.levelSince);
const priorLastOccurrence = prior(q.cached, ALERT_STATE_COLUMNS.lastOccurrenceMs);
const known = q.cached.isNotNull(priorLastOccurrence);
const step = q.cached.ident(ALERT_ADVANCE_COLUMNS.step);
const kind = q.cached.ident(DETECTION_KIND_COLUMN);

/** The string literal of each step. */
const STEPS = {
  hold: q.cached.string('hold'),
  idle: q.cached.string('idle'),
  fire: q.cached.string('fire'),
  accrue_up: q.cached.string('accrue_up'),
  firing: q.cached.string('firing'),
  resolve: q.cached.string('resolve'),
  accrue_down: q.cached.string('accrue_down'),
  retire: q.cached.string('retire'),
} as const satisfies Record<AlertStep, QueryExpressionNode>;

/** Whether the row takes each step. */
const STEP_IS = {
  hold: q.cached.binary(step, { equal: {} }, STEPS.hold),
  idle: q.cached.binary(step, { equal: {} }, STEPS.idle),
  fire: q.cached.binary(step, { equal: {} }, STEPS.fire),
  accrue_up: q.cached.binary(step, { equal: {} }, STEPS.accrue_up),
  firing: q.cached.binary(step, { equal: {} }, STEPS.firing),
  resolve: q.cached.binary(step, { equal: {} }, STEPS.resolve),
  accrue_down: q.cached.binary(step, { equal: {} }, STEPS.accrue_down),
  retire: q.cached.binary(step, { equal: {} }, STEPS.retire),
} as const satisfies Record<AlertStep, QueryExpressionNode>;

const FIRED = q.cached.string('fired');
const RESOLVED = q.cached.string('resolved');
const RETIRED = q.cached.string('retired');
const ESCALATED = q.cached.string('escalated');
const DE_ESCALATED = q.cached.string('de-escalated');
const KIND_IS_FIRED = q.cached.binary(kind, { equal: {} }, FIRED);
const KIND_IS_RESOLVED = q.cached.binary(kind, { equal: {} }, RESOLVED);
const KIND_IS_RETIRED = q.cached.binary(kind, { equal: {} }, RETIRED);

const FLOAT_ZERO = q.cached.cast(q.cached.number(0), 'float64');
const FLOAT_ONE = q.cached.cast(q.cached.number(1), 'float64');
/** A NULL typed as a double, so the column has a type an upload can carry. */
const nullDouble = q.cached.when([{ when: FALSE, then: FLOAT_ZERO }], NULL);
const heldBefore = q.cached.coalesceCall([prior(q.cached, ALERT_STATE_COLUMNS.held), FALSE]);
const progressOccurrences = q.cached.when(
  [{ when: q.cached.isNull(priorGate), then: FLOAT_ONE }],
  q.cached.binary(priorGate, { add: {} }, q.cached.number(1)),
);
const admitted = q.cached.binary(
  q.cached.ident(ALERT_JOIN_COLUMNS.admitted),
  { equal: {} },
  q.cached.number(1),
);
const EMPTY_LIST = q.cached.list([]);
const priorHistoryValues = q.cached.coalesceCall([
  prior(q.cached, ALERT_STATE_COLUMNS.historyValues),
  EMPTY_LIST,
]);
const historyLevelsItem = q.cached.selectItemAs(
  ALERT_STATE_COLUMNS.historyLevels,
  q.cached.listSlice(
    q.cached.listConcat([
      q.cached.coalesceCall([prior(q.cached, ALERT_STATE_COLUMNS.historyLevels), EMPTY_LIST]),
      q.cached.list([
        q.cached.when(
          [{ when: present, then: q.cached.coalesceCall([evaluated, EMPTY_STRING]) }],
          NULL,
        ),
      ]),
    ]),
    -ALERT_HISTORY_LENGTH,
  ),
);
const progressedSinceKnown = q.cached.and([known, q.cached.not(heldBefore)]);
const priorElapsedIsNull = q.cached.isNull(priorElapsed);
const priorLevelIsNull = q.cached.isNull(priorLevel);
const turnedAway = q.cached.or(
  q.cached.isNull(evaluated),
  q.cached.and([q.cached.isNull(priorGate), q.cached.not(admitted)]),
);
const evaluatedIsNotNull = q.cached.isNotNull(evaluated);
/** The hold condition under `no_data: hold`: absent, known, and holding machine state. */
const ABSENT_WITH_STATE = q.cached.and([
  q.cached.not(present),
  known,
  q.cached.or(q.cached.isNotNull(priorLevel), q.cached.isNotNull(priorGate)),
]);
/** The step of every instance in a retirement run. */
const RETIRE_STEP = q.cached.when(
  [{ when: q.cached.isNotNull(priorLevel), then: STEPS.retire }],
  STEPS.idle,
);

/** The reading widened to double while preserving NULL through arithmetic. */
const READING_DOUBLE = queryTemplate({ value: 'expression' }, ({ value }, tq) =>
  tq.binary(value, { add: {} }, FLOAT_ZERO),
);

/** The history ring buffer with this occurrence's reading pushed. Absent instances push NULL. */
const HISTORY_VALUES = queryTemplate({ reading: 'expression' }, ({ reading }, tq) =>
  tq.listSlice(
    tq.listConcat([
      priorHistoryValues,
      tq.list([tq.case({ branches: [{ when: present, then: reading }], else: NULL })]),
    ]),
    -ALERT_HISTORY_LENGTH,
  ),
);

/**
 * The gate progress in elapsed milliseconds at the occurrence end `ms`. The
 * elapsed time feeding a duration gate excludes the span around a held
 * occurrence on both sides: absence is not evidence the condition held or
 * cleared.
 */
const PROGRESS_ELAPSED = queryTemplate({ ms: 'expression' }, ({ ms }, tq) => {
  const delta = tq.case({
    branches: [
      {
        when: progressedSinceKnown,
        then: tq.binary(tq.cast(ms, 'float64'), { subtract: {} }, priorLastOccurrence),
      },
    ],
    else: FLOAT_ZERO,
  });
  return tq.case({
    branches: [{ when: priorElapsedIsNull, then: FLOAT_ZERO }],
    else: tq.binary(priorElapsed, { add: {} }, delta),
  });
});

/**
 * The step of an evaluation run, given whether an absent instance with
 * machine state is held and the two gate predicates.
 */
const EVALUATED_STEP = queryTemplate(
  { hold: 'bool', fire: 'expression', resolve: 'expression' },
  ({ hold, fire, resolve }, tq) =>
    tq.case({
      branches: [
        { when: tq.binary(ABSENT_WITH_STATE, { and: {} }, hold), then: STEPS.hold },
        {
          when: priorLevelIsNull,
          then: tq.case({
            branches: [
              { when: turnedAway, then: STEPS.idle },
              { when: fire, then: STEPS.fire },
            ],
            else: STEPS.accrue_up,
          }),
        },
      ],
      else: tq.case({
        branches: [
          { when: evaluatedIsNotNull, then: STEPS.firing },
          { when: resolve, then: STEPS.resolve },
        ],
        else: STEPS.accrue_down,
      }),
    }),
);

const STEP_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ADVANCE_COLUMNS.step);
const PROGRESS_OCCURRENCES_ITEM = q.cached.selectItemAs(
  ALERT_ADVANCE_COLUMNS.progressOccurrences,
  progressOccurrences,
);
const PROGRESS_ELAPSED_ALIAS = q.cached.unqualifiedIdentifier(
  ALERT_ADVANCE_COLUMNS.progressElapsedMs,
);
const HISTORY_VALUES_ALIAS = q.cached.unqualifiedIdentifier(ALERT_STATE_COLUMNS.historyValues);
const LABEL_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ATTRIBUTES.label);

/**
 * The first transition query, over the join query's rows: each instance's
 * step, the gate progress it would accrue, the ring buffer with this
 * occurrence's `reading` pushed (a null reading for an absent instance,
 * kept so the values and levels stay positionally paired), and the instance
 * label. Every column is appended beside the join's.
 */
const ADVANCE_QUERY = queryTemplate(
  'statement',
  {
    step: 'expression',
    elapsed: 'expression',
    reading: 'expression',
    label: 'expression',
    context: 'context',
    input: 'relation',
  },
  ({ step: stepValue, elapsed, reading, label: labelValue, context, input }, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        tq.aliasedSelectItem(tq.selectItem(stepValue), STEP_ALIAS),
        PROGRESS_OCCURRENCES_ITEM,
        tq.aliasedSelectItem(tq.selectItem(elapsed), PROGRESS_ELAPSED_ALIAS),
        tq.aliasedSelectItem(
          tq.selectItem(HISTORY_VALUES.compose({ reading })),
          HISTORY_VALUES_ALIAS,
        ),
        historyLevelsItem,
        tq.aliasedSelectItem(tq.selectItem(labelValue), LABEL_ALIAS),
      ],
      from: input,
      context,
    }),
);

const levelItem = q.cached.selectItemAs(
  DETECTION_LEVEL_COLUMN,
  q.cached.when(
    [
      { when: q.cached.or(STEP_IS.hold, STEP_IS.accrue_down), then: priorLevel },
      { when: q.cached.or(STEP_IS.fire, STEP_IS.firing), then: evaluated },
    ],
    NULL,
  ),
);
const accruing = q.cached.or(STEP_IS.accrue_up, STEP_IS.accrue_down);
const gateOccurrencesItem = q.cached.selectItemAs(
  ALERT_STATE_COLUMNS.gateOccurrences,
  q.cached.when(
    [
      { when: STEP_IS.hold, then: priorGate },
      { when: accruing, then: q.cached.ident(ALERT_ADVANCE_COLUMNS.progressOccurrences) },
    ],
    NULL,
  ),
);
const gateElapsedItem = q.cached.selectItemAs(
  ALERT_STATE_COLUMNS.gateElapsedMs,
  q.cached.when(
    [
      { when: STEP_IS.hold, then: priorElapsed },
      { when: accruing, then: q.cached.ident(ALERT_ADVANCE_COLUMNS.progressElapsedMs) },
    ],
    NULL,
  ),
);
const heldItem = q.cached.selectItemAs(
  ALERT_STATE_COLUMNS.held,
  q.cached.when([{ when: STEP_IS.hold, then: TRUE }], FALSE),
);
const retainedItem = q.cached.selectItemAs(
  ALERT_TRANSITION_COLUMNS.retained,
  q.cached.when(
    [
      {
        when: q.cached.or(
          present,
          q.cached.and([
            q.cached.not(STEP_IS.idle),
            q.cached.not(STEP_IS.resolve),
            q.cached.not(STEP_IS.retire),
          ]),
        ),
        then: TRUE,
      },
    ],
    FALSE,
  ),
);
/** The steps that preserve the episode start time, the resolving row included. */
const carriesFiredAt = q.cached.or(
  q.cached.or(q.cached.or(STEP_IS.hold, STEP_IS.resolve), STEP_IS.retire),
  q.cached.or(STEP_IS.firing, STEP_IS.accrue_down),
);
const entersLevel = q.cached.or(q.cached.or(STEP_IS.fire, STEP_IS.resolve), STEP_IS.retire);
const keepsLevelSince = q.cached.or(STEP_IS.hold, STEP_IS.accrue_down);
const FIRED_AT_ALIAS = q.cached.unqualifiedIdentifier(ALERT_STATE_COLUMNS.firedAt);
const LEVEL_SINCE_ALIAS = q.cached.unqualifiedIdentifier(ALERT_STATE_COLUMNS.levelSince);
const LAST_OCCURRENCE_ALIAS = q.cached.unqualifiedIdentifier(ALERT_STATE_COLUMNS.lastOccurrenceMs);
const VALUE_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ATTRIBUTES.value);
const evaluatedLevelItem = q.cached.selectItemAs(ALERT_ATTRIBUTES.evaluatedLevel, evaluated);
const valuesItem = q.cached.selectItemAs(
  ALERT_ATTRIBUTES.values,
  q.cached.ident(ALERT_STATE_COLUMNS.historyValues),
);
const evaluatedLevelsItem = q.cached.selectItemAs(
  ALERT_ATTRIBUTES.evaluatedLevels,
  q.cached.ident(ALERT_STATE_COLUMNS.historyLevels),
);
/** The level ranks of the evaluated and the prior level. */
const RANKS: LevelRanks = {
  evaluated: levelRank(q.cached, evaluated),
  prior: levelRank(q.cached, priorLevel),
};
const KIND_ITEM = q.cached.selectItemAs(DETECTION_KIND_COLUMN, transitionKind(q.cached, RANKS));
const SAME_RANK = q.cached.equal(RANKS.evaluated, RANKS.prior);

/**
 * The second transition query, over the advance's rows: the transition
 * kind, the state to carry (the held level, `fired_at`, `level_since`, the
 * gate progress, the occurrence timestamp, the hold flag), whether the row
 * is retained, and the record fields that do not depend on the kind.
 */
const STATE_QUERY = queryTemplate(
  'statement',
  {
    ms: 'expression',
    iso: 'expression',
    value: 'expression',
    context: 'context',
    input: 'relation',
  },
  ({ ms, iso, value, context, input }, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        KIND_ITEM,
        levelItem,
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.case({
              branches: [
                { when: STEP_IS.fire, then: iso },
                { when: carriesFiredAt, then: priorFiredAt },
              ],
              else: NULL,
            }),
          ),
          FIRED_AT_ALIAS,
        ),
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.case({
              branches: [
                { when: entersLevel, then: iso },
                {
                  when: STEP_IS.firing,
                  then: tq.case({
                    branches: [{ when: SAME_RANK, then: priorLevelSince }],
                    else: iso,
                  }),
                },
                { when: keepsLevelSince, then: priorLevelSince },
              ],
              else: NULL,
            }),
          ),
          LEVEL_SINCE_ALIAS,
        ),
        gateOccurrencesItem,
        gateElapsedItem,
        tq.aliasedSelectItem(tq.selectItem(tq.cast(ms, 'float64')), LAST_OCCURRENCE_ALIAS),
        heldItem,
        retainedItem,
        tq.aliasedSelectItem(tq.selectItem(value), VALUE_ALIAS),
        evaluatedLevelItem,
        valuesItem,
        evaluatedLevelsItem,
      ],
      from: input,
      context,
    }),
);

/** The level ranks of the evaluated and the prior level. */
interface LevelRanks {
  evaluated: QueryExpressionNode;
  prior: QueryExpressionNode;
}

/** The transition kind from the step and, for a firing instance, the change of level rank. */
function transitionKind(build: QueryBuilder, ranks: LevelRanks): QueryExpressionNode {
  return build.when(
    [
      { when: STEP_IS.fire, then: FIRED },
      { when: STEP_IS.resolve, then: RESOLVED },
      { when: STEP_IS.retire, then: RETIRED },
      {
        when: STEP_IS.firing,
        then: build.when(
          [
            {
              when: build.binary(ranks.evaluated, { greater_than: {} }, ranks.prior),
              then: ESCALATED,
            },
            {
              when: build.binary(ranks.evaluated, { less_than: {} }, ranks.prior),
              then: DE_ESCALATED,
            },
          ],
          NULL,
        ),
      },
    ],
    NULL,
  );
}

const label = q.cached.ident(ALERT_ATTRIBUTES.label);
const closed = q.cached.or(KIND_IS_RESOLVED, KIND_IS_RETIRED);
const recordLevel = q.cached.when([{ when: closed, then: priorLevel }], evaluated);
const previousLevel = q.cached.when([{ when: KIND_IS_FIRED, then: NULL }], priorLevel);
const verb = q.cached.case({
  operand: kind,
  branches: [
    { when: FIRED, then: q.cached.string(' fired at ') },
    { when: ESCALATED, then: q.cached.string(' escalated to ') },
    { when: DE_ESCALATED, then: q.cached.string(' de-escalated to ') },
    { when: RESOLVED, then: q.cached.string(' resolved from ') },
    { when: RETIRED, then: q.cached.string(' retired from ') },
  ],
  else: NULL,
});
const transition = q.cached.sha256Hex(kind);
const entered = q.cached.and([q.cached.isNotNull(kind), q.cached.not(closed)]);
const recordLevelItem = q.cached.selectItemAs(ALERT_ATTRIBUTES.level, recordLevel);
const previousLevelItem = q.cached.selectItemAs(ALERT_ATTRIBUTES.previousLevel, previousLevel);
const RECORD_FIRED_AT_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ATTRIBUTES.firedAt);
const EVENT_ID_ALIAS = q.cached.unqualifiedIdentifier(ALERT_TRANSITION_COLUMNS.eventId);
const VALUE_PREFIX = q.cached.string(' (value ');
const VALUE_SUFFIX = q.cached.string(')');

/** The OTel severity of each alert level. */
const SEVERITIES = {
  critical: q.cached.string(ALERT_LEVEL_SEVERITY.critical),
  warning: q.cached.string(ALERT_LEVEL_SEVERITY.warning),
  info: q.cached.string(ALERT_LEVEL_SEVERITY.info),
} as const satisfies Record<AlertLevel, QueryExpressionNode>;

/** The string literal of each retirement reason. */
const REASONS = {
  version: q.cached.string('version'),
  disabled: q.cached.string('disabled'),
  deleted: q.cached.string('deleted'),
} as const satisfies Record<AlertRetireReason, SlotValue<'string'>>;

/** The OTel severity of the record's level, `info` for a closing transition. */
const SEVERITY_ITEM = q.cached.selectItemAs(
  ALERT_TRANSITION_COLUMNS.severity,
  q.cached.when(
    [{ when: closed, then: LEVEL_LITERALS.info }],
    levelCase(q.cached, recordLevel, (level) => SEVERITIES[level], NULL),
  ),
);

/** The instance hash: SHA-256 of `instance:` followed by the instance key. */
const INSTANCE_HASH = q.cached.sha256Hex(
  q.cached.concat([q.cached.string('instance:'), q.cached.ident(ALERT_KEY_COLUMN)]),
);

/** `CASE WHEN <entered> THEN CASE <record level> WHEN <level> THEN value(level) … END END AS <alias>`. */
function conditionItem(
  alias: string,
  value: (level: AlertLevel) => TemplateInput<QueryExpressionNode>,
  tq: TemplateQueryFactories,
): TemplateInput<QuerySelectListItemNode> {
  return tq.aliasedSelectItem(
    tq.selectItem(
      tq.case({
        branches: [
          {
            when: entered,
            then: tq.case({
              operand: recordLevel,
              branches: ALERT_LEVELS.map((level) => ({
                when: LEVEL_LITERALS[level],
                then: value(level),
              })),
              else: NULL,
            }),
          },
        ],
        else: NULL,
      }),
    ),
    tq.unqualifiedIdentifier(alias),
  );
}

/**
 * The condition attribute items of the entered level, one for each column
 * of `ALERT_CONDITION_COLUMNS`: the predicate text, the bound of `above` and
 * `below` as a double, and the band of `between` and `outside` as a list of
 * two doubles. A level whose condition is of another kind yields NULL. Each
 * level's condition kind and bounds are parameters ({@link LEVEL_COMPARATORS}),
 * and its predicate text is a literal slot value.
 */
function conditionItems(
  slots: TemplateSlots<typeof LEVEL_TEXT_SLOTS>,
  tq: TemplateQueryFactories,
): TemplateInput<QuerySelectListItemNode>[] {
  const when = (
    level: AlertLevel,
    kind: LevelConditionKind,
    value: TemplateInput<QueryExpressionNode>,
  ): TemplateInput<QueryExpressionNode> =>
    tq.case({
      branches: [
        {
          when: tq.binary(
            LEVEL_COMPARATORS[level].kind,
            { equal: {} },
            CONDITION_KIND_LITERALS[kind],
          ),
          then: value,
        },
      ],
      else: NULL,
    });
  const bound = (level: AlertLevel, kind: 'above' | 'below') =>
    when(level, kind, LEVEL_COMPARATORS[level].low);
  const band = (level: AlertLevel, kind: 'between' | 'outside') =>
    when(level, kind, tq.list([LEVEL_COMPARATORS[level].low, LEVEL_COMPARATORS[level].high]));
  return [
    conditionItem(
      ALERT_CONDITION_COLUMNS.predicate,
      (level) => when(level, 'predicate', slots[`${level}_text`]),
      tq,
    ),
    conditionItem(ALERT_CONDITION_COLUMNS.above, (level) => bound(level, 'above'), tq),
    conditionItem(ALERT_CONDITION_COLUMNS.below, (level) => bound(level, 'below'), tq),
    conditionItem(ALERT_CONDITION_COLUMNS.between, (level) => band(level, 'between'), tq),
    conditionItem(ALERT_CONDITION_COLUMNS.outside, (level) => band(level, 'outside'), tq),
  ];
}

/** The reading as ` (value <reading>)`, empty without one. */
const READING_TEXT = queryTemplate({ value: 'expression' }, ({ value }, tq) =>
  tq.case({
    branches: [{ when: tq.isNull(value), then: EMPTY_STRING }],
    else: tq.call('concat', [VALUE_PREFIX, tq.call('toString', [value]), VALUE_SUFFIX]),
  }),
);

const BODY_ALIAS = q.cached.unqualifiedIdentifier(ALERT_TRANSITION_COLUMNS.body);

/**
 * The third transition query, over the state's rows: the record fields
 * that depend on the kind — the record's level (the level closed from on a
 * resolve or retirement), the previous level, `fired_at`, the severity, the
 * body sentence, the event id over `(workflow, step, instance, kind,
 * occurrence)`, the entered level's condition attributes, and then `extra`:
 * the retirement reason of a retirement run. Each column is named after the
 * attribute it is emitted as, so the emit consists of column reads only; a
 * row without a kind carries NULL in all of them.
 */
const RECORDS_QUERY = queryTemplate(
  'statement',
  {
    iso: 'expression',
    workflow_ref: 'expression',
    step_index: 'string',
    body_prefix: 'expression',
    reading: 'expression',
    extra: { list: 'select_item' },
    context: 'context',
    input: 'relation',
    ...LEVEL_TEXT_SLOTS,
  },
  (slots, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        recordLevelItem,
        previousLevelItem,
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.case({ branches: [{ when: KIND_IS_FIRED, then: slots.iso }], else: priorFiredAt }),
          ),
          RECORD_FIRED_AT_ALIAS,
        ),
        SEVERITY_ITEM,
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.call('concat', [slots.body_prefix, label, verb, recordLevel, slots.reading]),
          ),
          BODY_ALIAS,
        ),
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.sha256Hex(
              tq.call('concat', [
                tq.sha256Hex(slots.workflow_ref),
                tq.sha256Hex(slots.step_index),
                tq.sha256Hex(INSTANCE_HASH),
                transition,
                tq.sha256Hex(slots.iso),
              ]),
            ),
          ),
          EVENT_ID_ALIAS,
        ),
        ...conditionItems(slots, tq),
        slots.extra,
      ],
      from: slots.input,
      context: slots.context,
    }),
);

/**
 * The slots of a transition statement: the join's slots, the occurrence end
 * `ms` and its ISO time `iso`, the instance `label`, the `workflow_ref` and
 * `step_index` the event ids hash, the record bodies' `body_prefix`, and
 * each level's predicate text.
 */
const TRANSITION_SLOTS = {
  ...JOIN_SLOTS,
  ms: 'expression',
  iso: 'expression',
  label: 'expression',
  workflow_ref: 'expression',
  step_index: 'string',
  body_prefix: 'expression',
  ...LEVEL_TEXT_SLOTS,
} as const;

/** The slot of a retirement run: the reason it retires firing instances with. */
const RETIRE_SLOTS = { reason: 'string' } as const;
const REASON_ALIAS = q.cached.unqualifiedIdentifier(ALERT_ATTRIBUTES.reason);

/** The slot of a machine with a value column: the column holding the reading. */
const READING_SLOTS = { value_column: 'identifier' } as const;

/**
 * The slots of an evaluation run: whether an absent instance with machine
 * state is held, and whether each gate is a duration. The gates' thresholds
 * are parameters ({@link GATE_THRESHOLDS}).
 */
const GATE_SLOTS = {
  hold: 'bool',
  up_duration: 'bool',
  down_duration: 'bool',
} as const;

/** The gate of each direction: `up` fires an instance, `down` resolves it. */
type GateDirection = 'up' | 'down';

/** The name of the parameter of the threshold of the `direction` gate. */
function gateThresholdParameter(direction: GateDirection): string {
  return `_alert_${direction}_threshold`;
}

/**
 * The threshold of each gate as a `Float64` placeholder, whose value a run
 * passes as a parameter ({@link gateThresholdParameters}): an occurrence
 * gate's occurrence count, or a duration gate's duration in milliseconds.
 * The gate compares it with the progress, which is a double.
 */
const GATE_THRESHOLDS: Readonly<Record<GateDirection, QueryExpressionNode>> = {
  up: q.cached.placeholder(gateThresholdParameter('up'), 'float64'),
  down: q.cached.placeholder(gateThresholdParameter('down'), 'float64'),
};

/** The reading expressions of the advance, state, and records stages. */
interface ReadingInputs {
  /** The reading the history pushes. */
  readonly history: TemplateInput<QueryExpressionNode>;
  /** The reading as the record's value. */
  readonly value: TemplateInput<QueryExpressionNode>;
  /** The reading as the body's ` (value <reading>)` suffix. */
  readonly text: TemplateInput<QueryExpressionNode>;
}

/** The reading inputs of a machine without a value column. */
const NO_READING: ReadingInputs = { history: NULL, value: nullDouble, text: EMPTY_STRING };

/**
 * The reading inputs of the value column `column`. The reading joins the
 * buffer as a double: ClickHouse has no array element supertype for a 64-bit
 * integer beside the buffer's doubles.
 */
function columnReading(column: QuerySlotNode<SlotValue<'identifier'>>): ReadingInputs {
  const reading = READING_DOUBLE.compose({ value: column });
  return { history: reading, value: reading, text: READING_TEXT.compose({ value: column }) };
}

/** The {@link JOIN_SLOTS} of a transition template's slots, which a join composes. */
function joinSlots(slots: TemplateSlots<typeof JOIN_SLOTS>) {
  const { instance, columns, context } = slots;
  return { instance, columns, context };
}

/** The join of a machine without an instance limit over the evaluation relation `evaluation`. */
function unlimitedJoin(
  slots: TemplateSlots<typeof JOIN_SLOTS>,
  evaluation: TemplateInput<QueryRelationNode>,
) {
  return JOIN_QUERIES.unlimited.compose({ ...joinSlots(slots), evaluation });
}

/** The join of a machine with an instance limit over the evaluation relation `evaluation`. */
function limitedJoin(
  slots: TemplateSlots<typeof JOIN_SLOTS & typeof JOIN_LIMIT_SLOTS>,
  evaluation: TemplateInput<QueryRelationNode>,
) {
  return JOIN_QUERIES.limited.compose({ ...joinSlots(slots), evaluation, rank: slots.rank });
}

/** The predicate text slots of a transition template's slots, which the records stage composes. */
function textSlots(
  slots: TemplateSlots<typeof LEVEL_TEXT_SLOTS>,
): TemplateSlots<typeof LEVEL_TEXT_SLOTS> {
  return {
    critical_text: slots.critical_text,
    warning_text: slots.warning_text,
    info_text: slots.info_text,
  };
}

/**
 * The joined evaluation, transitions, state, and record fields of an
 * occurrence, over the join `join`, with `step` as the advance stage's step,
 * `reading` as the reading inputs, and `extra` as the records' last items.
 */
function transitionStatement(
  slots: TemplateSlots<typeof TRANSITION_SLOTS>,
  join: TemplateInput<SlotValue<'statement'>>,
  reading: ReadingInputs,
  step: TemplateInput<QueryExpressionNode>,
  elapsed: TemplateInput<QueryExpressionNode>,
  extra: readonly TemplateInput<QuerySelectListItemNode>[],
): TemplateInput<SlotValue<'statement'>> {
  const { ms, iso, context } = slots;
  const advance = ADVANCE_QUERY.compose({
    step,
    elapsed,
    reading: reading.history,
    label: slots.label,
    context,
    input: join,
  });
  const state = STATE_QUERY.compose({ ms, iso, value: reading.value, context, input: advance });
  return RECORDS_QUERY.compose({
    iso,
    workflow_ref: slots.workflow_ref,
    step_index: slots.step_index,
    body_prefix: slots.body_prefix,
    reading: reading.text,
    extra,
    context,
    input: state,
    ...textSlots(slots),
  });
}

/** A transition template, which a machine binds with the slot values of its variant. */
type TransitionTemplate = QueryTemplate<SlotTypes, QueryQueryExpressionNode>;

/**
 * A transition template and its node query, which every machine of the
 * variant shares. A run passes the machine's arguments and the run's values
 * ({@link AlertTransitionBinding}).
 */
interface TransitionVariant {
  readonly template: TransitionTemplate;
  readonly query: StructuredNodeQueryNode<AlertTransitionBinding>;
}

/** Passes the template and the node query of `variant` to `mark`. */
function markTransitionVariant(
  { template, query }: MarkedFields<TransitionVariant, { template: 'mark'; query: 'mark' }>,
  mark: InternedMark,
): void {
  mark.holder(template);
  mark.node(query);
}

/** The {@link TransitionVariant} of `template`. */
function transitionVariant(template: TransitionTemplate): TransitionVariant {
  return {
    template,
    query: singleLevelQuery<AlertTransitionBinding>(
      (_context, binding) => alertTransitionStatement(binding.machine, binding),
      { settings: NULL_EXTENDED_JOIN_SETTINGS.settings, parameters: bindingParameters },
    ),
  };
}

/** The transition variants of a machine without an instance limit and of one with it. */
interface AdmissionVariants {
  readonly unlimited: TransitionVariant;
  readonly limited: TransitionVariant;
}

/**
 * The transition variants of one run kind: of a machine without a value
 * column (`none`), of one with a value column whose evaluation selects the
 * flags (`value`), and of one whose transition computes the flags from the
 * value column (`computed`, {@link computedFlagsEvaluation}).
 */
interface TransitionVariants {
  readonly none: AdmissionVariants;
  readonly value: AdmissionVariants;
  readonly computed: AdmissionVariants;
}

/** The transition templates of a retirement run. */
function retireTransitions(): TransitionVariants {
  const build = (
    slots: TemplateSlots<typeof TRANSITION_SLOTS & typeof RETIRE_SLOTS>,
    join: TemplateInput<SlotValue<'statement'>>,
    reading: ReadingInputs,
    tq: TemplateQueryFactories,
  ) =>
    transitionStatement(
      slots,
      join,
      reading,
      RETIRE_STEP,
      PROGRESS_ELAPSED.compose({ ms: slots.ms }),
      [tq.aliasedSelectItem(tq.selectItem(slots.reason), REASON_ALIAS)],
    );
  const base = { ...TRANSITION_SLOTS, ...RETIRE_SLOTS } as const;
  return {
    none: {
      unlimited: transitionVariant(
        queryTemplate('statement', base, (slots, tq) =>
          build(slots, unlimitedJoin(slots, EVALUATION_RELATION), NO_READING, tq),
        ),
      ),
      limited: transitionVariant(
        queryTemplate('statement', { ...base, ...JOIN_LIMIT_SLOTS }, (slots, tq) =>
          build(slots, limitedJoin(slots, EVALUATION_RELATION), NO_READING, tq),
        ),
      ),
    },
    value: {
      unlimited: transitionVariant(
        queryTemplate('statement', { ...base, ...READING_SLOTS }, (slots, tq) =>
          build(
            slots,
            unlimitedJoin(slots, EVALUATION_RELATION),
            columnReading(slots.value_column),
            tq,
          ),
        ),
      ),
      limited: transitionVariant(
        queryTemplate(
          'statement',
          { ...base, ...READING_SLOTS, ...JOIN_LIMIT_SLOTS },
          (slots, tq) =>
            build(
              slots,
              limitedJoin(slots, EVALUATION_RELATION),
              columnReading(slots.value_column),
              tq,
            ),
        ),
      ),
    },
    computed: {
      unlimited: transitionVariant(
        queryTemplate('statement', { ...base, ...READING_SLOTS }, (slots, tq) =>
          build(
            slots,
            unlimitedJoin(slots, computedFlagsEvaluation(slots, tq)),
            columnReading(slots.value_column),
            tq,
          ),
        ),
      ),
      limited: transitionVariant(
        queryTemplate(
          'statement',
          { ...base, ...READING_SLOTS, ...JOIN_LIMIT_SLOTS },
          (slots, tq) =>
            build(
              slots,
              limitedJoin(slots, computedFlagsEvaluation(slots, tq)),
              columnReading(slots.value_column),
              tq,
            ),
        ),
      ),
    },
  };
}

/**
 * The transition templates of an evaluation run. Each gate's predicate
 * reads the progress of its kind: `CASE WHEN <duration> THEN <elapsed> ELSE
 * <occurrences> END >= <threshold>`. The run computes both progress values.
 */
function evaluatedTransitions(): TransitionVariants {
  const build = (
    slots: TemplateSlots<typeof TRANSITION_SLOTS & typeof GATE_SLOTS>,
    join: TemplateInput<SlotValue<'statement'>>,
    reading: ReadingInputs,
    tq: TemplateQueryFactories,
  ) => {
    const elapsed = PROGRESS_ELAPSED.compose({ ms: slots.ms });
    const gate = (duration: QuerySlotNode<SlotValue<'bool'>>, threshold: QueryExpressionNode) =>
      tq.binary(
        tq.case({ branches: [{ when: duration, then: elapsed }], else: progressOccurrences }),
        { greater_than_or_equal: {} },
        threshold,
      );
    const step = EVALUATED_STEP.compose({
      hold: slots.hold,
      fire: gate(slots.up_duration, GATE_THRESHOLDS.up),
      resolve: gate(slots.down_duration, GATE_THRESHOLDS.down),
    });
    return transitionStatement(slots, join, reading, step, elapsed, []);
  };
  const base = { ...TRANSITION_SLOTS, ...GATE_SLOTS } as const;
  return {
    none: {
      unlimited: transitionVariant(
        queryTemplate('statement', base, (slots, tq) =>
          build(slots, unlimitedJoin(slots, EVALUATION_RELATION), NO_READING, tq),
        ),
      ),
      limited: transitionVariant(
        queryTemplate('statement', { ...base, ...JOIN_LIMIT_SLOTS }, (slots, tq) =>
          build(slots, limitedJoin(slots, EVALUATION_RELATION), NO_READING, tq),
        ),
      ),
    },
    value: {
      unlimited: transitionVariant(
        queryTemplate('statement', { ...base, ...READING_SLOTS }, (slots, tq) =>
          build(
            slots,
            unlimitedJoin(slots, EVALUATION_RELATION),
            columnReading(slots.value_column),
            tq,
          ),
        ),
      ),
      limited: transitionVariant(
        queryTemplate(
          'statement',
          { ...base, ...READING_SLOTS, ...JOIN_LIMIT_SLOTS },
          (slots, tq) =>
            build(
              slots,
              limitedJoin(slots, EVALUATION_RELATION),
              columnReading(slots.value_column),
              tq,
            ),
        ),
      ),
    },
    computed: {
      unlimited: transitionVariant(
        queryTemplate('statement', { ...base, ...READING_SLOTS }, (slots, tq) =>
          build(
            slots,
            unlimitedJoin(slots, computedFlagsEvaluation(slots, tq)),
            columnReading(slots.value_column),
            tq,
          ),
        ),
      ),
      limited: transitionVariant(
        queryTemplate(
          'statement',
          { ...base, ...READING_SLOTS, ...JOIN_LIMIT_SLOTS },
          (slots, tq) =>
            build(
              slots,
              limitedJoin(slots, computedFlagsEvaluation(slots, tq)),
              columnReading(slots.value_column),
              tq,
            ),
        ),
      ),
    },
  };
}

/** The transition templates of a retirement run and of an evaluation run. */
const TRANSITIONS = {
  retire: retireTransitions(),
  evaluate: evaluatedTransitions(),
} as const;

/** The duration slot value of `gate`: whether it is a duration. */
function gateDuration(gate: AlertPersistenceGate): QueryExpressionNode {
  return 'occurrences' in gate ? FALSE : TRUE;
}

/** The threshold of `gate`: its occurrence count, or its duration in milliseconds. */
function gateThreshold(gate: AlertPersistenceGate): number {
  return 'occurrences' in gate ? gate.occurrences : gate.durationMs;
}

/** The values of the {@link GATE_THRESHOLDS} parameters of the gates `up` and `down`. */
function gateThresholdParameters(
  up: AlertPersistenceGate,
  down: AlertPersistenceGate,
): Readonly<Record<string, number>> {
  return {
    [gateThresholdParameter('up')]: gateThreshold(up),
    [gateThresholdParameter('down')]: gateThreshold(down),
  };
}

/**
 * The transition statement of one machine: the template of its variant, the
 * statements it binds, and the values of its parameters, built when the
 * machine is constructed: its levels' comparators
 * (`levelComparatorParameters`), the gates' thresholds of an evaluation run
 * ({@link GATE_THRESHOLDS}), and the instance limit (`alertLimitParameters`).
 */
export interface AlertTransitionArguments {
  readonly variant: TransitionVariant;
  readonly statements: AlertTransitionStatements;
  readonly parameters: Readonly<Record<string, string | number>>;
}

/** Passes the variant and the statements of `args` to `mark`. The parameter values are data. */
export function markAlertTransitionArguments(
  {
    variant,
    statements,
  }: MarkedFields<
    AlertTransitionArguments,
    { variant: 'mark'; statements: 'mark'; parameters: 'skip' }
  >,
  mark: InternedMark,
): void {
  markTransitionVariant(variant, mark);
  mark.holder(statements);
}

/** A transition statement: an instance statement of a kept machine, or the query of a machine that a run built. */
type TransitionStatement = QueryInvocationNode<QueryQueryExpressionNode> | InstanceStatement;

/**
 * A machine's statement for a run that holds absent instances and for one
 * that does not: the run's values are parameters. The statement of a run that
 * does not hold is bound when the machine is constructed. The statement of a
 * run that holds is the same statement for a retirement run, whose template
 * has no hold slot, and for a machine under `no_data: hold`; for any other
 * machine it is bound on the first run that holds, from the arguments of the
 * other with `true` in its hold slot, so both have one shape. Both are bound
 * with the builders of the machine's workflow, so machines whose arguments
 * are equal share them. The statements of a machine that its owner keeps
 * across runs (`AlertMachineInput.kept`) are instance statements, which keep
 * their compiles.
 */
export class AlertTransitionStatements implements InternedHolder {
  readonly free: TransitionStatement;
  /** The statement of a run that holds, or the builders that bind it on its first read. */
  #held: TransitionStatement | QueryBuilder;
  /** See `AlertMachineInput.kept`. */
  readonly kept: boolean;

  constructor(
    build: QueryBuilder,
    free: QueryInvocationNode<QueryQueryExpressionNode>,
    held: QueryInvocationNode<QueryQueryExpressionNode> | undefined,
    kept: boolean,
  ) {
    this.free = statementOf(free, kept);
    this.#held = held === undefined ? build : held === free ? this.free : statementOf(held, kept);
    this.kept = kept;
  }

  /** Passes the two transition statements to `mark`. The builders hold no node. */
  markInterned(mark: InternedMark): void {
    markStatement(this.free, mark);
    const held = this.#held;
    if (isTransitionStatement(held)) {
      markStatement(held, mark);
    }
    // `kept` is a boolean.
  }

  get held(): TransitionStatement {
    const held = this.#held;
    if (isTransitionStatement(held)) {
      return held;
    }
    const free = this.free instanceof InstanceStatement ? this.free.query : this.free;
    const { template, prepared } = free;
    const args = free.arguments.slice();
    args[template.slotNames.indexOf('hold')] = TRUE;
    const parts: InvocationParts = { template, prepared, arguments: args };
    // The prepared body of the free statement is a query expression.
    const query = held.node(
      QueryInvocationNode,
      parts,
    ) as QueryInvocationNode<QueryQueryExpressionNode>;
    const statement = statementOf(query, this.kept);
    this.#held = statement;
    return statement;
  }
}

/** Whether `value` is a transition statement, and not the builders that bind one. */
function isTransitionStatement(
  value: TransitionStatement | QueryBuilder,
): value is TransitionStatement {
  return value instanceof InstanceStatement || QueryInvocationNode.is(value);
}

/** The per-run arguments of a machine's transition statement. */
export interface AlertTransitionRun {
  /** The evaluated table, or the order stage's output for an authored `order_by`. */
  readonly evaluation: AbstractExpression;
  /** The carried alert state. */
  readonly state: AbstractExpression;
  /** The occurrence end. */
  readonly occurrence: AlertOccurrence;
  /** Whether an absent instance is held whatever `no_data` says. */
  readonly hold: boolean;
  /** The workflow ref of the run, which the event ids hash and the record bodies name. */
  readonly workflowRef: string;
}

/** The values of one transition run that its statement binds: the run without its tables. */
export type AlertTransitionValues = Omit<AlertTransitionRun, 'evaluation' | 'state'>;

/** The arguments of one run of a transition query: the machine's arguments and the run's values. */
export interface AlertTransitionBinding extends AlertTransitionValues {
  readonly machine: AlertTransitionArguments;
}

/**
 * A run of the transition query of `machine` over the evaluation and the
 * carried state of `run`, which the run binds under `NODE_QUERY_SOURCE` and
 * {@link PRIOR_SOURCE}.
 */
export function alertTransitionRun(
  machine: AlertTransitionArguments,
  run: AlertTransitionRun,
): NodeQueryRun<AlertTransitionBinding> {
  return {
    query: machine.variant.query,
    tables: [
      [NODE_QUERY_SOURCE, run.evaluation],
      [PRIOR_SOURCE, run.state],
    ],
    arguments: {
      machine,
      occurrence: run.occurrence,
      hold: run.hold,
      workflowRef: run.workflowRef,
    },
  };
}

/**
 * The transition arguments of `config` over the join arguments `join` and
 * the group dimensions whose identity is `identity` in the detect step at
 * `stepIndex`, built when the machine is constructed. `kept` is whether the
 * machine's owner keeps it across runs (`AlertMachineInput.kept`). The
 * levels' predicate texts, the gates' kinds and `no_data` are literal slot
 * values, and the levels' comparators, the gates' thresholds and the
 * instance limit are parameters, so machines that differ only in them bind
 * one template to one shape. A machine whose transition
 * computes the flags (`AlertMachineConfig.flags`) binds the `computed`
 * variant.
 */
export function alertTransitionArguments(
  build: QueryBuilder,
  config: AlertMachineConfig,
  join: AlertJoinArguments,
  identity: DetectionGroupIdentity,
  stepIndex: number,
  kept: boolean,
): AlertTransitionArguments {
  const values = {
    ...join.values,
    ...join.limited,
    ...levelTextValues(build, config.conditions),
    label: identity.label,
    step_index: build.string(String(stepIndex)),
    ...(config.valueColumn === null ? {} : { value_column: build.ident(config.valueColumn) }),
  };
  const variant = transitionFlags(config);
  const admission = join.limited === null ? 'unlimited' : 'limited';
  const parameters = {
    ...levelComparatorParameters(config.conditions),
    ...alertLimitParameters(config.limit),
  };
  if (config.retire !== null) {
    const retire = TRANSITIONS.retire[variant][admission];
    const statement = boundTransition(build, retire, { ...values, reason: REASONS[config.retire] });
    return {
      variant: retire,
      statements: new AlertTransitionStatements(build, statement, statement, kept),
      parameters,
    };
  }
  const evaluate = TRANSITIONS.evaluate[variant][admission];
  const gated = {
    ...values,
    up_duration: gateDuration(config.up),
    down_duration: gateDuration(config.down),
  };
  const evaluated = { ...parameters, ...gateThresholdParameters(config.up, config.down) };
  if (config.noData === 'hold') {
    const held = boundTransition(build, evaluate, { ...gated, hold: TRUE });
    return {
      variant: evaluate,
      statements: new AlertTransitionStatements(build, held, held, kept),
      parameters: evaluated,
    };
  }
  const free = boundTransition(build, evaluate, { ...gated, hold: FALSE });
  return {
    variant: evaluate,
    statements: new AlertTransitionStatements(build, free, undefined, kept),
    parameters: evaluated,
  };
}

/**
 * The {@link TransitionVariants} entry of `config`. Throws a `TypeError` for
 * a machine whose transition computes the flags without a value column.
 */
function transitionFlags(config: AlertMachineConfig): keyof TransitionVariants {
  if (config.flags === 'evaluation') {
    return config.valueColumn === null ? 'none' : 'value';
  }
  if (config.valueColumn === null) {
    throw new TypeError('A transition that computes the alert flags reads a value column.');
  }
  return 'computed';
}

/**
 * The statement of `variant` over the machine's `values`, bound with
 * `build`, with the run's values as the {@link TRANSITION_PARAMETERS}
 * placeholders and the root level's context as the context every run of the
 * variant's query binds.
 */
function boundTransition(
  build: QueryBuilder,
  variant: TransitionVariant,
  values: Readonly<Record<string, SlotBinding>>,
): QueryInvocationNode<QueryQueryExpressionNode> {
  const statement = build.bind(variant.template, {
    ...values,
    ...RUN_PLACEHOLDERS,
    context: variant.query.renderContexts[0],
  });
  if (!QueryInvocationNode.is(statement)) {
    throw new TypeError('A transition template binds to an invocation.');
  }
  return statement as QueryInvocationNode<QueryQueryExpressionNode>;
}

/**
 * The parameters a transition statement reads the run's values from: the
 * occurrence end in milliseconds and as ISO text, the workflow ref, and the
 * record bodies' prefix.
 */
export const TRANSITION_PARAMETERS = {
  ms: '_alert_occurrence_ms',
  iso: '_alert_occurrence_iso',
  workflowRef: '_alert_workflow_ref',
  bodyPrefix: '_alert_body_prefix',
} as const;

/**
 * The placeholders of {@link TRANSITION_PARAMETERS} in the slots of a
 * transition template. The occurrence end is a `Float64`, the type every
 * reader casts it to, so every occurrence gives the parameter one type.
 */
const RUN_PLACEHOLDERS = {
  ms: q.cached.placeholder(TRANSITION_PARAMETERS.ms, 'float64'),
  iso: q.cached.placeholder(TRANSITION_PARAMETERS.iso, 'string'),
  workflow_ref: q.cached.placeholder(TRANSITION_PARAMETERS.workflowRef, 'string'),
  body_prefix: q.cached.placeholder(TRANSITION_PARAMETERS.bodyPrefix, 'string'),
};

/** The parameter values of the run `binding`, which a transition query passes ({@link alertTransitionParameters}). */
function bindingParameters(binding: AlertTransitionBinding): Readonly<Record<string, unknown>> {
  return alertTransitionParameters(binding, binding.machine.parameters);
}

/**
 * The parameter values of one run of a machine's transition statement: the
 * {@link TRANSITION_PARAMETERS} of `run`, and the machine's `parameters`
 * (`AlertTransitionArguments.parameters`).
 */
export function alertTransitionParameters(
  run: AlertTransitionValues,
  parameters: AlertTransitionArguments['parameters'],
): Readonly<Record<string, unknown>> {
  return {
    ...parameters,
    [TRANSITION_PARAMETERS.ms]: run.occurrence.ms,
    [TRANSITION_PARAMETERS.iso]: run.occurrence.iso,
    [TRANSITION_PARAMETERS.workflowRef]: run.workflowRef,
    [TRANSITION_PARAMETERS.bodyPrefix]: `${run.workflowRef}: `,
  };
}

/**
 * The columns of the transition rows, in order: the join's columns
 * `joinColumns`, then the columns the advance, state, and records stages
 * append, which {@link transitionStatement} composes, and the retirement
 * reason of a retirement run (`retire`).
 */
export function alertTransitionColumns(
  joinColumns: readonly string[],
  retire: boolean,
): readonly string[] {
  return [
    ...joinColumns,
    ALERT_ADVANCE_COLUMNS.step,
    ALERT_ADVANCE_COLUMNS.progressOccurrences,
    ALERT_ADVANCE_COLUMNS.progressElapsedMs,
    ALERT_STATE_COLUMNS.historyValues,
    selectItemName(historyLevelsItem),
    ALERT_ATTRIBUTES.label,
    DETECTION_KIND_COLUMN,
    selectItemName(levelItem),
    ALERT_STATE_COLUMNS.firedAt,
    ALERT_STATE_COLUMNS.levelSince,
    ...[gateOccurrencesItem, gateElapsedItem].map(selectItemName),
    ALERT_STATE_COLUMNS.lastOccurrenceMs,
    ...[heldItem, retainedItem].map(selectItemName),
    ALERT_ATTRIBUTES.value,
    ...[evaluatedLevelItem, valuesItem, evaluatedLevelsItem].map(selectItemName),
    ...[recordLevelItem, previousLevelItem].map(selectItemName),
    ALERT_ATTRIBUTES.firedAt,
    ALERT_TRANSITION_COLUMNS.severity,
    ALERT_TRANSITION_COLUMNS.body,
    ALERT_TRANSITION_COLUMNS.eventId,
    ...Object.values(ALERT_CONDITION_COLUMNS),
    ...(retire ? [ALERT_ATTRIBUTES.reason] : []),
  ];
}

/**
 * The joined evaluation, transitions, state, and record fields of one
 * occurrence: the machine's statement for whether the run holds absent
 * instances. The run's values are parameters ({@link alertTransitionParameters}).
 */
export function alertTransitionStatement(
  args: AlertTransitionArguments,
  run: AlertTransitionValues,
): TransitionStatement {
  return run.hold ? args.statements.held : args.statements.free;
}
