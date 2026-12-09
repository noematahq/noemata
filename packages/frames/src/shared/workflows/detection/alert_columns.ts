import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryExpressionNode,
  type QueryUnqualifiedIdentifierNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import {
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { ALERT_ATTRIBUTES } from '../records/record_attributes.ts';
import type { AlertFlagSource } from './alert_config.ts';
import { ALERT_KEY_COLUMN, ALERT_STATE_COLUMNS } from './alert_state.ts';
import {
  DETECTION_KIND_COLUMN,
  DETECTION_LEVEL_COLUMN,
  DETECTION_RESERVED_OUTPUT_COLUMNS,
} from './detection_columns.ts';

/**
 * The column contract between a variant's lowered evaluation and the alert
 * machine (§3's lowering rule: the machine consumes columns, never condition
 * text). The variant compiles each level's enter and leave conditions into
 * the evaluation query as 0/1 flag columns under these names, or the
 * transition computes them from the reading and each level's comparator,
 * and the variant names its numeric reading — when it has one — through the
 * node's `valueColumn`.
 *
 * The flag names live in the `noemata.internal.` namespace: `noemata.*` is
 * runtime-reserved (`RECORD_ATTRIBUTE_NAME_PATTERN`), so an internal column
 * that reaches an attribute fold is stripped by the existing rule rather
 * than leaking into records. The machine consumes them and drops them from
 * its output.
 */
export const ALERT_INTERNAL_COLUMN_PREFIX = 'noemata.internal.alert.';

/** The aliases the alert machine's join query reads the evaluation and the carried state under. */
export const ALERT_JOIN_ALIASES = { evaluation: 'c', prior: 'p' } as const;

/**
 * The constant marker (`1`) every alerting evaluation carries. After the
 * machine's full join with the carried state, the marker is NULL exactly on
 * a row the evaluation had no instance for, and that is how the join query
 * reads absence.
 */
export const ALERT_PRESENT_COLUMN = `${ALERT_INTERNAL_COLUMN_PREFIX}present`;

/** The authored `order_by`'s rank, appended by the order stage for admission. */
export const ALERT_ORDER_COLUMN = `${ALERT_INTERNAL_COLUMN_PREFIX}order`;

/** The carried state's columns as the join query names them beside the evaluation's. */
export function alertPriorColumn(column: string): string {
  return `${ALERT_INTERNAL_COLUMN_PREFIX}prior.${column}`;
}

/** Columns the join query computes and the transition step reads. */
export const ALERT_JOIN_COLUMNS = {
  known: `${ALERT_INTERNAL_COLUMN_PREFIX}known`,
  evaluated: `${ALERT_INTERNAL_COLUMN_PREFIX}evaluated`,
  admitted: `${ALERT_INTERNAL_COLUMN_PREFIX}admitted`,
  rejected: `${ALERT_INTERNAL_COLUMN_PREFIX}rejected`,
  duplicates: `${ALERT_INTERNAL_COLUMN_PREFIX}duplicates`,
} as const;

/** Columns the advance query computes and the state query reads (`alert_transition_query.ts`). */
export const ALERT_ADVANCE_COLUMNS = {
  step: `${ALERT_INTERNAL_COLUMN_PREFIX}step`,
  progressOccurrences: `${ALERT_INTERNAL_COLUMN_PREFIX}progress.occurrences`,
  progressElapsedMs: `${ALERT_INTERNAL_COLUMN_PREFIX}progress.elapsed_ms`,
} as const;

/** Columns the transition queries append beside the records' attribute columns. */
export const ALERT_TRANSITION_COLUMNS = {
  retained: `${ALERT_INTERNAL_COLUMN_PREFIX}retained`,
  eventId: `${ALERT_INTERNAL_COLUMN_PREFIX}event.id`,
  severity: `${ALERT_INTERNAL_COLUMN_PREFIX}severity`,
  body: `${ALERT_INTERNAL_COLUMN_PREFIX}body`,
} as const;

/**
 * The condition attribute columns of every transition: the predicate text
 * under `alert.condition`, and a comparator's bound or band under
 * `alert.condition.<op>`. A row whose level has no condition of a column's
 * kind holds NULL in it, and the emitter skips the attribute.
 */
export const ALERT_CONDITION_COLUMNS = {
  predicate: ALERT_ATTRIBUTES.condition,
  above: `${ALERT_ATTRIBUTES.condition}.above`,
  below: `${ALERT_ATTRIBUTES.condition}.below`,
  between: `${ALERT_ATTRIBUTES.condition}.between`,
  outside: `${ALERT_ATTRIBUTES.condition}.outside`,
} as const;

/** The enter and leave flag column of each level. */
const FLAG_COLUMNS: Readonly<Record<'enter' | 'leave', Readonly<Record<AlertLevel, string>>>> = {
  enter: {
    critical: `${ALERT_INTERNAL_COLUMN_PREFIX}enter.critical`,
    warning: `${ALERT_INTERNAL_COLUMN_PREFIX}enter.warning`,
    info: `${ALERT_INTERNAL_COLUMN_PREFIX}enter.info`,
  },
  leave: {
    critical: `${ALERT_INTERNAL_COLUMN_PREFIX}leave.critical`,
    warning: `${ALERT_INTERNAL_COLUMN_PREFIX}leave.warning`,
    info: `${ALERT_INTERNAL_COLUMN_PREFIX}leave.info`,
  },
};

export function alertEnterColumn(level: AlertLevel): string {
  return FLAG_COLUMNS.enter[level];
}

export function alertLeaveColumn(level: AlertLevel): string {
  return FLAG_COLUMNS.leave[level];
}

/**
 * The machine's presence marker, then the enter and leave flag of each of
 * the three levels: the columns that every alerting evaluation appends.
 */
export const ALERT_FLAG_COLUMNS: readonly string[] = [
  ALERT_PRESENT_COLUMN,
  ...ALERT_LEVELS.flatMap((level) => [FLAG_COLUMNS.enter[level], FLAG_COLUMNS.leave[level]]),
];

/** `1` under {@link ALERT_PRESENT_COLUMN}, the select item of the presence marker. */
export const ALERT_PRESENT_ITEM: QueryAliasedSelectItemNode = q.cached.aliasedSelectItem(
  q.cached.selectItem(q.cached.number('1')),
  q.cached.unqualifiedIdentifier(ALERT_PRESENT_COLUMN),
);

/** The alias of each level's enter and leave flag column. */
const FLAG_ALIASES: Readonly<
  Record<'enter' | 'leave', Readonly<Record<AlertLevel, QueryUnqualifiedIdentifierNode>>>
> = {
  enter: {
    critical: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.enter.critical),
    warning: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.enter.warning),
    info: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.enter.info),
  },
  leave: {
    critical: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.leave.critical),
    warning: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.leave.warning),
    info: q.cached.unqualifiedIdentifier(FLAG_COLUMNS.leave.info),
  },
};

/** The alias of `level`'s enter or leave flag column, which a flag item template binds. */
export function alertFlagAlias(
  flag: 'enter' | 'leave',
  level: AlertLevel,
): QueryUnqualifiedIdentifierNode {
  return FLAG_ALIASES[flag][level];
}

/**
 * `predicate`, an authored predicate that the document fixes, as the select
 * item of `level`'s enter or leave flag column, built at document parse.
 */
export function alertFlagItem(
  build: QueryBuilder,
  flag: 'enter' | 'leave',
  level: AlertLevel,
  predicate: QueryExpressionNode,
): QueryAliasedSelectItemNode {
  return build.aliasedSelectItem(build.selectItem(predicate), FLAG_ALIASES[flag][level]);
}

/** The state and detection output columns no alerting detection may group by. */
const RESERVED_GROUP_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(ALERT_STATE_COLUMNS),
  ...DETECTION_RESERVED_OUTPUT_COLUMNS,
]);

/**
 * Throws a `DetectionConfigError` for an alerting detection's group-by
 * column that collides with the alert machine's vocabulary: a `noemata.` or
 * `alert.` name, a state column, a detection output column, or the value
 * column `valueColumn`, `null` for a detection without one.
 */
export function validateAlertGroupNames(
  groupBy: readonly string[],
  valueColumn: string | null,
): void {
  for (const name of groupBy) {
    if (
      name.startsWith('noemata.') ||
      name.startsWith('alert.') ||
      RESERVED_GROUP_NAMES.has(name) ||
      name === valueColumn
    ) {
      throw new DetectionConfigError(
        `group_by column "${name}" collides with the reserved alert vocabulary.`,
      );
    }
  }
}

/**
 * Fail before any state advances when the lowered evaluation does not honor
 * the contract: an evaluation that selects the flags (`flags: 'evaluation'`)
 * needs the presence marker and every flag column, the key column must
 * exist, the value column (when configured) must exist, every group-by
 * column must exist, and the evaluation must not already have the appended
 * `level`/`kind` columns.
 * The definition node checks the group-by names ({@link validateAlertGroupNames}).
 */
export function validateAlertEvaluation(
  table: Table,
  machine: { valueColumn: string | null; groupBy: readonly string[]; flags: AlertFlagSource },
): void {
  const { valueColumn, groupBy } = machine;
  if (table.numRows === 0) {
    // An empty occurrence reads no columns — and an engine may hand back a
    // schemaless empty table, so there is nothing to check against.
    return;
  }
  for (const name of groupBy) {
    if (!table.hasColumn(name)) {
      throw new DetectionConfigError(
        `group_by column "${name}" is missing from the evaluation (${table.names.join(', ')}).`,
      );
    }
  }
  for (const name of [DETECTION_LEVEL_COLUMN, DETECTION_KIND_COLUMN]) {
    if (table.hasColumn(name)) {
      throw new DetectionConfigError(
        `the evaluation already has a "${name}" column; the alert machine appends it.`,
      );
    }
  }
  if (valueColumn !== null && !table.hasColumn(valueColumn)) {
    throw new DetectionConfigError(
      `the alert evaluation is missing its "${valueColumn}" value column.`,
    );
  }
  const required = machine.flags === 'evaluation' ? ALERT_FLAG_COLUMNS : [];
  for (const name of [...required, ALERT_KEY_COLUMN]) {
    if (!table.hasColumn(name)) {
      throw new DetectionConfigError(`the alert evaluation is missing its "${name}" column.`);
    }
  }
}
