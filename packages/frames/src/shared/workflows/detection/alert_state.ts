import { type DataType } from '@uwdata/flechette';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { toArrowDataType } from '@noemata/frames-schema/values/arrow_type_spec.ts';
import { Table } from '@noemata/table/table.ts';
import { decodeStepValue, type EncodedStepValue } from '../runtime/step_value_codec.ts';

/** The run-state key the detect step's checkpoint carries alert state under. */
export const ALERT_STATE_KEY = 'noemata.alert';

/** The run-state key of the retirement context (`AlertRetirementContext`), staged beside the alert state. */
export const ALERT_RETIREMENT_CONTEXT_KEY = 'noemata.alert.retirement';

/** The run-state key of the evaluation's columns without rows, which a retirement run evaluates. */
export const ALERT_RETIREMENT_EVALUATION_KEY = 'noemata.alert.retirement.evaluation';

/** Every run-state key the alert machine writes. */
export const ALERT_STATE_KEYS: readonly string[] = [
  ALERT_STATE_KEY,
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
];

/** How many readings the per-instance ring buffer keeps — a fixed constant, no knob. */
export const ALERT_HISTORY_LENGTH = 10;

/**
 * The key column, the encoded group values (`groupKey`) of an instance. An
 * alerting detection's evaluation statement selects it as its last column
 * (`AlertGroupsNode.keyItem`), and the carried state stores it as its first
 * column. The join condition, the duplicate count,
 * the instance hash and the admission tie-break read it. A state table
 * without it was written by an earlier layout ({@link readAlertState}).
 */
export const ALERT_KEY_COLUMN = 'noemata.internal.alert.key';

/**
 * Columns of the carried-state table beside the key and the group
 * dimensions: one row per instance, every column flat and typed, so the
 * state reads back through `@expr/workflow_state` as a table a user can
 * query and joins to the next occurrence's evaluation as a plain relation.
 * The phase determines the gate's direction: `level` null is quiet (a
 * non-null gate is the accrual towards firing under `for.up`), `level`
 * non-null is firing (`fired_at` set, a non-null gate is the accrual
 * towards resolving under `for.down`). `level_since` is the occurrence
 * when a firing instance entered its current level.
 * `last_occurrence_ms` is the base of the next duration-gate delta, and
 * `held` marks an instance the previous occurrence held under
 * `no_data: hold`, whose next delta is excluded from duration gates. The
 * ring buffer is two parallel lists of the last {@link ALERT_HISTORY_LENGTH}
 * readings, oldest first: a null element in both is a no-data occurrence,
 * and a present occurrence with no verdict has `''` in the levels list, so
 * the two stay distinct (the same marker the `alert.evaluated_levels`
 * attribute uses).
 */
export const ALERT_STATE_COLUMNS = {
  level: 'level',
  firedAt: 'fired_at',
  levelSince: 'level_since',
  gateOccurrences: 'gate_occurrences',
  gateElapsedMs: 'gate_elapsed_ms',
  historyValues: 'history_values',
  historyLevels: 'history_levels',
  lastOccurrenceMs: 'last_occurrence_ms',
  held: 'held',
} as const;

const ALERT_STATE_COLUMN_TYPES: Readonly<Record<string, DataType>> = {
  [ALERT_KEY_COLUMN]: toArrowDataType('utf8'),
  [ALERT_STATE_COLUMNS.level]: toArrowDataType('utf8'),
  [ALERT_STATE_COLUMNS.firedAt]: toArrowDataType('utf8'),
  [ALERT_STATE_COLUMNS.levelSince]: toArrowDataType('utf8'),
  [ALERT_STATE_COLUMNS.gateOccurrences]: toArrowDataType('float64'),
  [ALERT_STATE_COLUMNS.gateElapsedMs]: toArrowDataType('float64'),
  [ALERT_STATE_COLUMNS.historyValues]: toArrowDataType({ list: { type: 'float64' } }),
  [ALERT_STATE_COLUMNS.historyLevels]: toArrowDataType({ list: { type: 'utf8' } }),
  [ALERT_STATE_COLUMNS.lastOccurrenceMs]: toArrowDataType('float64'),
  [ALERT_STATE_COLUMNS.held]: toArrowDataType('bool'),
};

/**
 * The persisted table's columns in order: the key, the instance columns (the
 * group dimensions, then the carried source values an absent instance's
 * transition rows still read), then the state.
 */
export function alertStateColumns(instanceColumns: readonly string[]): string[] {
  return [ALERT_KEY_COLUMN, ...instanceColumns, ...Object.values(ALERT_STATE_COLUMNS)];
}

/**
 * The nullability of the state columns that the state projection selects as
 * not nullable: every carried instance has its reading history, the
 * occurrence it was last judged at, and whether that occurrence held it.
 * The other columns are nullable.
 */
const NOT_NULL_STATE_COLUMNS: Readonly<Record<string, boolean>> = {
  [ALERT_STATE_COLUMNS.historyValues]: false,
  [ALERT_STATE_COLUMNS.historyLevels]: false,
  [ALERT_STATE_COLUMNS.lastOccurrenceMs]: false,
  [ALERT_STATE_COLUMNS.held]: false,
};

/**
 * An empty state table. `instanceTypes` types the instance columns as the
 * evaluation types them. The fields have the nullability of the state that
 * a run carries ({@link NOT_NULL_STATE_COLUMNS}), so the first occurrence's
 * transition reads the schema that later occurrences read.
 */
export function emptyAlertState(instanceTypes: Readonly<Record<string, DataType>>): Table {
  const names = alertStateColumns(Object.keys(instanceTypes));
  return Table.fromArrays(Object.fromEntries(names.map((name) => [name, []])), {
    types: {
      ...instanceTypes,
      ...ALERT_STATE_COLUMN_TYPES,
    },
  }).withNullability(NOT_NULL_STATE_COLUMNS);
}

/**
 * The carried alert state of a machine with the instance columns
 * `instanceColumns`, or `null` on the first run and for a table that an
 * earlier layout wrote: one without the key column, which the run discards,
 * so the workflow starts without state. Throws a `DetectionConfigError` for
 * an entry that is not a table, or a table of this layout without a column
 * of the machine, such as state that a detection with other group-by
 * columns wrote.
 */
export function readAlertState(
  state: Readonly<Record<string, EncodedStepValue>> | null,
  instanceColumns: readonly string[],
): Table | null {
  const encoded = state?.[ALERT_STATE_KEY];
  if (encoded === undefined) {
    return null;
  }
  const decoded = decodeStepValue(encoded);
  if (!(decoded instanceof Table)) {
    throw new DetectionConfigError(
      `the carried "${ALERT_STATE_KEY}" state entry is not the alert machine's table; bump the workflow's version to restart from empty state.`,
    );
  }
  if (!decoded.hasColumn(ALERT_KEY_COLUMN)) {
    return null;
  }
  const missing = alertStateColumns(instanceColumns).filter((name) => !decoded.hasColumn(name));
  if (missing.length > 0) {
    throw new DetectionConfigError(
      `the carried "${ALERT_STATE_KEY}" state table has no "${missing.join('", "')}" column, so it was written by another layout of the detection; bump the workflow's version to restart from empty state.`,
    );
  }
  return decoded;
}
