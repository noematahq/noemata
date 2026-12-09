import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { ZERO } from '@noemata/sql/query_literals.ts';
import {
  type QueryAliasedSelectItemNode,
  type QueryExpressionNode,
  type QuerySelectListItemNode,
  type QueryUnqualifiedIdentifierNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { queryTemplate, type TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type { TemplateInput, TemplateSlots } from '@noemata/sql/query_template_slot.ts';
import {
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  AlertLevelCondition,
  ValueComparator,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import {
  configuredAlertLevels,
  normalizeAlertTransition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type { ResolvedDetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { alertFlagAlias } from './alert_columns.ts';
import type { AlertFlagSource } from './alert_config.ts';
import { boundLiteral } from './alert_level_case.ts';
import { AlertLevelsNode, UNCONFIGURED_LEVEL_FLAGS } from './alert_levels_node.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import {
  detectionSourceStatementRun,
  sourceColumns,
  type DetectionSourceStatementRun,
} from './detection_source_query.ts';
import { selectItemName, type QueryNumberLiteralNode } from './detection_query.ts';
import type { ThresholdDetectionNode } from './detection_node.ts';

/**
 * The output column the threshold's reading lands under — the vocabulary of
 * the definition itself (`value: "EntryErrorRate"`), so an authored emit's
 * `where`/`order_by` and the machine's `alert.value` read the same name.
 */
export const THRESHOLD_VALUE_COLUMN = 'value';

/**
 * The level flags of a threshold's alert: the flag items that the
 * evaluation selects (`selected`), or `computed` for an alert whose levels
 * the alert transition reads as comparators on the value
 * ({@link thresholdLevels}).
 */
export type ThresholdLevels = { readonly selected: AlertLevelsNode } | { readonly computed: {} };

const COMPUTED_LEVELS: ThresholdLevels = { computed: {} };

/** The statement that computes the flags of `levels` (`AlertMachineInput.flags`). */
export function thresholdFlagSource(levels: ThresholdLevels): AlertFlagSource {
  return 'selected' in levels ? 'evaluation' : 'transition';
}

/**
 * The items of the grouped threshold query: the group dimensions, the
 * reading, `projections`, and with `levels` (`null` without an alert), the
 * flag items the evaluation selects and the alert's key item
 * (`AlertGroupsNode.keyItem`), as one list of `build`.
 */
export function thresholdItems(
  build: QueryBuilder,
  node: ThresholdDetectionNode,
  projections: readonly QueryAliasedSelectItemNode[],
  levels: ThresholdLevels | null,
): QueryListNode<QuerySelectListItemNode> {
  if (projections.length === 0 && levels === null) {
    return node.items;
  }
  return build.nodeList([
    ...node.items.body,
    ...projections,
    ...(levels === null
      ? []
      : [...('selected' in levels ? levels.selected.flagItems : []), node.groupBy.alert.keyItem]),
  ]);
}

/** The columns of {@link thresholdItems}, in order. */
export function thresholdColumns(
  node: ThresholdDetectionNode,
  projections: readonly QueryAliasedSelectItemNode[],
  levels: ThresholdLevels | null,
): string[] {
  return [
    ...sourceColumns(node.items),
    ...projections.map(selectItemName),
    ...(levels === null
      ? []
      : [...('selected' in levels ? levels.selected.flagColumns : []), ALERT_KEY_COLUMN]),
  ];
}

/**
 * Returns the grouped threshold query over the authored source and its
 * statement. A kept instance node uses an `InstanceStatement`.
 */
export function thresholdEvaluation(
  build: QueryBuilder,
  node: ThresholdDetectionNode,
  items: QueryListNode<QuerySelectListItemNode>,
  limit: QueryNumberLiteralNode | null,
  dialect: QueryDialect,
  kept: boolean,
): DetectionSourceStatementRun {
  const { clause } = node.groupBy;
  return detectionSourceStatementRun(
    build,
    {
      relation: node.source.relation(dialect, build),
      items,
      ...(node.where !== null && { where: node.where }),
      ...(clause.body.length > 0 && { group_by: clause }),
      ...(node.orderBy !== null && { order_by: node.orderBy }),
      ...(limit !== null && { limit }),
    },
    'query',
    kept,
  );
}

/** The resolved `limit` of `input` as a literal, or `null` without one. */
export function thresholdLimit(
  build: QueryBuilder,
  input: ResolvedDetectionThreshold,
): QueryNumberLiteralNode | null {
  return input.limit === undefined ? null : boundLiteral(build, input.limit);
}

/**
 * The level flags of a threshold's resolved `alert` over the reading. When
 * no level has an authored leave comparator and the detection has no
 * `require` guard, each flag reads only the value and the level's enter
 * comparator, and the alert transition computes the flags (`computed`), so
 * the evaluation statement does not depend on the comparators.
 *
 * Otherwise the evaluation selects the flags. A configured level's enter
 * flag is its enter comparator, ANDed with the `require` guard. Its leave
 * flag is the authored leave comparator, or the negation of the unguarded
 * enter comparator. A level that is not configured flags `0` to enter and
 * `1` to leave. Each flag item binds the template of its comparator kind
 * with the bounds as literal slot values, so detections that configure the
 * same comparator kinds at the same levels share one statement.
 */
export function thresholdLevels(
  build: QueryBuilder,
  alert: NonNullable<ResolvedDetectionThreshold['alert']>,
  node: ThresholdDetectionNode,
): ThresholdLevels {
  const { value, require } = node;
  const levels = configuredAlertLevels(alert);
  if (
    require === null &&
    levels.every((level) => normalizeAlertTransition(alert.levels[level]!).leave === null)
  ) {
    return COMPUTED_LEVELS;
  }
  const configured = new Set(levels);
  const selected = new AlertLevelsNode(
    ALERT_LEVELS.map((level) => {
      if (!configured.has(level)) {
        return UNCONFIGURED_LEVEL_FLAGS[level];
      }
      const transition = normalizeAlertTransition(alert.levels[level]!);
      const enter = alertFlagAlias('enter', level);
      const leave = alertFlagAlias('leave', level);
      return {
        level,
        enter: flagItem(
          build,
          transition.enter,
          value,
          enter,
          require === null ? MATCHED : { guarded: require },
        ),
        leave:
          transition.leave === null
            ? flagItem(build, transition.enter, value, leave, UNMATCHED)
            : flagItem(build, transition.leave, value, leave, MATCHED),
      };
    }),
  );
  return { selected };
}

/**
 * What a flag item flags: a reading that satisfies the comparator
 * (`matched`), one that does not (`unmatched`), or one that satisfies both
 * the comparator and the `require` guard (`guarded`).
 */
type FlagForm = { matched: {} } | { unmatched: {} } | { guarded: QueryExpressionNode };

const MATCHED: FlagForm = { matched: {} };
const UNMATCHED: FlagForm = { unmatched: {} };

/**
 * The select item `alias` that flags `form` of `comparator` over `value`, as
 * one invocation of the template of the comparator's kind.
 */
function flagItem(
  build: QueryBuilder,
  comparator: ValueComparator,
  value: QueryExpressionNode,
  alias: QueryUnqualifiedIdentifierNode,
  form: FlagForm,
): QuerySelectListItemNode {
  if ('above' in comparator || 'below' in comparator) {
    const [templates, bound] =
      'above' in comparator
        ? ([FLAG_ITEMS.above, comparator.above] as const)
        : ([FLAG_ITEMS.below, comparator.below] as const);
    const values = { value, bound: boundLiteral(build, bound), alias };
    if ('guarded' in form) {
      return build.bind(templates.guarded, { ...values, guard: form.guarded });
    }
    return build.bind('matched' in form ? templates.matched : templates.unmatched, values);
  }
  const [templates, [low, high]] =
    'between' in comparator
      ? ([FLAG_ITEMS.between, comparator.between] as const)
      : ([FLAG_ITEMS.outside, comparator.outside] as const);
  const values = { value, low: boundLiteral(build, low), high: boundLiteral(build, high), alias };
  if ('guarded' in form) {
    return build.bind(templates.guarded, { ...values, guard: form.guarded });
  }
  return build.bind('matched' in form ? templates.matched : templates.unmatched, values);
}

/**
 * Each configured level's comparator in record vocabulary — the
 * `alert.condition.*` attributes of its enter-kind records, and the
 * admission ranking's condition distance.
 */
export function thresholdConditions(
  alert: NonNullable<ResolvedDetectionThreshold['alert']>,
): Partial<Record<AlertLevel, AlertLevelCondition>> {
  return Object.fromEntries(
    configuredAlertLevels(alert).map((level) => [
      level,
      { comparator: normalizeAlertTransition(alert.levels[level]!).enter },
    ]),
  );
}

/** The slots of a flag item whose comparator has one bound: the reading, the bound and the flag's alias. */
const BOUND_SLOTS = {
  value: 'expression',
  bound: 'number',
  alias: 'unqualified_identifier',
} as const;

/** The slots of a flag item whose comparator has a band: the reading, the low and high bound and the flag's alias. */
const BAND_SLOTS = {
  value: 'expression',
  low: 'number',
  high: 'number',
  alias: 'unqualified_identifier',
} as const;

type Predicate = TemplateInput<QueryExpressionNode>;

/**
 * `comparison` as a flag: `coalesce(<comparison>, 0)`. A `NULL` reading
 * compares as `0`, so the negation of a comparison over it is `1`: `NOT
 * (NULL > 0.2)` would be `NULL`, which would leave both flags false and let
 * a `NULL` reading refresh a firing instance forever.
 */
const matched = (comparison: Predicate, tq: TemplateQueryFactories): Predicate =>
  tq.coalesceCall([comparison, ZERO]);

/** The negation of {@link matched}. */
const unmatched = (comparison: Predicate, tq: TemplateQueryFactories): Predicate =>
  tq.unary({ not: {} }, matched(comparison, tq));

/** `predicate` as the select item of the flag column `alias`. */
const aliased = (
  predicate: Predicate,
  alias: TemplateInput<QueryUnqualifiedIdentifierNode>,
  tq: TemplateQueryFactories,
): TemplateInput<QuerySelectListItemNode> => tq.aliasedSelectItem(tq.selectItem(predicate), alias);

/**
 * The flag item templates of a comparator with one bound: the comparison,
 * its negation, and the comparison ANDed with the `require` guard. The
 * guarded flag is `coalesce(<comparison> AND <guard>, 0)`, because the
 * in-memory engine does not type `AND` over `coalesce(<comparison>, 0)`.
 */
function boundFlagItems(
  compare: (
    slots: Pick<TemplateSlots<typeof BOUND_SLOTS>, 'value' | 'bound'>,
    tq: TemplateQueryFactories,
  ) => Predicate,
) {
  return {
    matched: queryTemplate('select_item', BOUND_SLOTS, (slots, tq) =>
      aliased(matched(compare(slots, tq), tq), slots.alias, tq),
    ),
    unmatched: queryTemplate('select_item', BOUND_SLOTS, (slots, tq) =>
      aliased(unmatched(compare(slots, tq), tq), slots.alias, tq),
    ),
    guarded: queryTemplate('select_item', { ...BOUND_SLOTS, guard: 'expression' }, (slots, tq) =>
      aliased(
        matched(tq.binary(compare(slots, tq), { and: {} }, slots.guard), tq),
        slots.alias,
        tq,
      ),
    ),
  };
}

/** The flag item templates of a comparator with a band, as {@link boundFlagItems} has them. */
function bandFlagItems(
  compare: (
    slots: Pick<TemplateSlots<typeof BAND_SLOTS>, 'value' | 'low' | 'high'>,
    tq: TemplateQueryFactories,
  ) => Predicate,
) {
  return {
    matched: queryTemplate('select_item', BAND_SLOTS, (slots, tq) =>
      aliased(matched(compare(slots, tq), tq), slots.alias, tq),
    ),
    unmatched: queryTemplate('select_item', BAND_SLOTS, (slots, tq) =>
      aliased(unmatched(compare(slots, tq), tq), slots.alias, tq),
    ),
    guarded: queryTemplate('select_item', { ...BAND_SLOTS, guard: 'expression' }, (slots, tq) =>
      aliased(
        matched(tq.binary(compare(slots, tq), { and: {} }, slots.guard), tq),
        slots.alias,
        tq,
      ),
    ),
  };
}

/** The flag item templates of each comparator kind. */
const FLAG_ITEMS = {
  above: boundFlagItems(({ value, bound }, tq) => tq.binary(value, { greater_than: {} }, bound)),
  below: boundFlagItems(({ value, bound }, tq) => tq.binary(value, { less_than: {} }, bound)),
  between: bandFlagItems(({ value, low, high }, tq) =>
    tq.binary(
      tq.binary(value, { greater_than_or_equal: {} }, low),
      { and: {} },
      tq.binary(value, { less_than_or_equal: {} }, high),
    ),
  ),
  outside: bandFlagItems(({ value, low, high }, tq) =>
    tq.binary(
      tq.binary(value, { less_than: {} }, low),
      { or: {} },
      tq.binary(value, { greater_than: {} }, high),
    ),
  ),
};
