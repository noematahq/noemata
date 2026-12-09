import {
  q,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryPlaceholderNode,
} from '@noemata/sql/query_node.ts';
import type { TemplateValues } from '@noemata/sql/query_template_slot.ts';
import type { AlertLevelCondition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import {
  ALERT_LEVEL_RANK,
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { QueryNumberLiteralNode } from './detection_query.ts';

/** The string literal of each alert level. */
export const LEVEL_LITERALS = {
  critical: q.cached.string('critical'),
  warning: q.cached.string('warning'),
  info: q.cached.string('info'),
} as const satisfies Record<AlertLevel, QueryExpressionNode>;

/** The rank (`ALERT_LEVEL_RANK`) of each alert level as a number literal. */
export const LEVEL_RANKS = {
  critical: q.cached.number(ALERT_LEVEL_RANK.critical),
  warning: q.cached.number(ALERT_LEVEL_RANK.warning),
  info: q.cached.number(ALERT_LEVEL_RANK.info),
} as const satisfies Record<AlertLevel, QueryExpressionNode>;

/**
 * A `CASE` over `operand` with one branch for each alert level, highest
 * rank first, whose value is `value(level)`, else `otherwise`. A module
 * constant or a template body builds it.
 */
export function levelCase(
  build: QueryBuilder,
  operand: QueryExpressionNode,
  value: (level: AlertLevel) => QueryExpressionNode,
  otherwise: QueryExpressionNode,
): QueryExpressionNode {
  return build.simpleCase(
    operand,
    ALERT_LEVELS.map((level) => ({ when: LEVEL_LITERALS[level], then: value(level) })),
    otherwise,
  );
}

/**
 * The kind of a level's condition, which a statement reads as a string
 * parameter: a comparator, an authored predicate, or `none` for a level that
 * is not configured or carries no condition.
 */
export type LevelConditionKind = 'none' | 'above' | 'below' | 'between' | 'outside' | 'predicate';

/** The string literal of each condition kind. */
export const CONDITION_KIND_LITERALS = {
  none: q.cached.string('none'),
  above: q.cached.string('above'),
  below: q.cached.string('below'),
  between: q.cached.string('between'),
  outside: q.cached.string('outside'),
  predicate: q.cached.string('predicate'),
} as const satisfies Record<LevelConditionKind, QueryExpressionNode>;

/** The condition kind, low bound and high bound of one level, as placeholders of a statement. */
export interface LevelComparator {
  readonly kind: QueryPlaceholderNode;
  readonly low: QueryPlaceholderNode;
  readonly high: QueryPlaceholderNode;
}

/** The name of the parameter of `part` of `level`'s comparator. */
function comparatorParameter(level: AlertLevel, part: keyof LevelComparator): string {
  return `_alert_${level}_${part}`;
}

/**
 * The comparator of each alert level as placeholders, whose values a run
 * passes as parameters ({@link levelComparatorParameters}): the kind as a
 * string, and the bounds as `Float64`.
 */
export const LEVEL_COMPARATORS: Readonly<Record<AlertLevel, LevelComparator>> = {
  critical: {
    kind: q.cached.placeholder(comparatorParameter('critical', 'kind'), 'string'),
    low: q.cached.placeholder(comparatorParameter('critical', 'low'), 'float64'),
    high: q.cached.placeholder(comparatorParameter('critical', 'high'), 'float64'),
  },
  warning: {
    kind: q.cached.placeholder(comparatorParameter('warning', 'kind'), 'string'),
    low: q.cached.placeholder(comparatorParameter('warning', 'low'), 'float64'),
    high: q.cached.placeholder(comparatorParameter('warning', 'high'), 'float64'),
  },
  info: {
    kind: q.cached.placeholder(comparatorParameter('info', 'kind'), 'string'),
    low: q.cached.placeholder(comparatorParameter('info', 'low'), 'float64'),
    high: q.cached.placeholder(comparatorParameter('info', 'high'), 'float64'),
  },
};

/**
 * The values of the {@link LEVEL_COMPARATORS} parameters under `conditions`:
 * each level's condition kind, and the low and high bound of a comparator
 * (the bound of `above` and `below` is `low`). A level without a condition
 * has the kind `none`, and a bound that the kind does not read is `0`.
 * Throws a `DetectionConfigError` for a bound that is not finite.
 */
export function levelComparatorParameters(
  conditions: Partial<Record<AlertLevel, AlertLevelCondition>>,
): Readonly<Record<string, string | number>> {
  return Object.fromEntries(
    ALERT_LEVELS.flatMap((level) => {
      const [kind, low, high] = comparatorValues(conditions[level]);
      return [
        [comparatorParameter(level, 'kind'), kind],
        [comparatorParameter(level, 'low'), finiteBound(low)],
        [comparatorParameter(level, 'high'), finiteBound(high)],
      ];
    }),
  );
}

/** The kind, low and high bound of `condition`, which is `undefined` for a level without one. */
function comparatorValues(
  condition: AlertLevelCondition | undefined,
): readonly [LevelConditionKind, number, number] {
  if (condition === undefined) {
    return ['none', 0, 0];
  }
  if ('predicate' in condition) {
    return ['predicate', 0, 0];
  }
  const { comparator } = condition;
  if ('above' in comparator) {
    return ['above', comparator.above, 0];
  }
  if ('below' in comparator) {
    return ['below', comparator.below, 0];
  }
  return 'between' in comparator
    ? ['between', ...comparator.between]
    : ['outside', ...comparator.outside];
}

/** The slots of a statement that reads each level's predicate text. */
export const LEVEL_TEXT_SLOTS = {
  critical_text: 'string',
  warning_text: 'string',
  info_text: 'string',
} as const;

const EMPTY_TEXT = q.cached.string('');

/**
 * The {@link LEVEL_TEXT_SLOTS} values under `conditions`: the text of each
 * level's authored predicate, and `''` for a level without one.
 */
export function levelTextValues(
  build: QueryBuilder,
  conditions: Partial<Record<AlertLevel, AlertLevelCondition>>,
): TemplateValues<typeof LEVEL_TEXT_SLOTS> {
  const text = (condition: AlertLevelCondition | undefined) =>
    condition !== undefined && 'predicate' in condition
      ? build.string(condition.predicate)
      : EMPTY_TEXT;
  return {
    critical_text: text(conditions.critical),
    warning_text: text(conditions.warning),
    info_text: text(conditions.info),
  };
}

/** A comparator bound as a document leaf. Throws a `DetectionConfigError` for a bound that is not finite. */
export function boundLiteral(build: QueryBuilder, value: number): QueryNumberLiteralNode {
  return build.number(finiteBound(value));
}

/** The comparator bound `value`. Throws a `DetectionConfigError` for a bound that is not finite. */
function finiteBound(value: number): number {
  if (!Number.isFinite(value)) {
    throw new DetectionConfigError(`a comparator value must be finite; got ${value}.`);
  }
  return value;
}
