import { bool } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { taggedRowKey } from '@noemata/table/ops/_row_key.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';

export const VALUE_CHANGE_STATE_KEY = 'noemata.value_change';
export const VALUE_CHANGE_COLUMNS = {
  value: 'noemata.internal.value_change.value_after',
  before: 'noemata.internal.value_change.value_before',
  time: 'noemata.internal.value_change.last_seen',
  output: 'noemata.internal.value_change.output',
} as const;

/** The persisted table's columns: the identity columns (group dimensions, then carried source values), the value, and its time. */
export function valueChangeStateColumns(identityColumns: readonly string[]): string[] {
  return [...identityColumns, VALUE_CHANGE_COLUMNS.value, VALUE_CHANGE_COLUMNS.time];
}

/**
 * The columns of the table {@link advanceValueChange} returns, in order: the
 * persisted columns, the transient projections, the prior value, and the
 * change flag.
 */
export function valueChangeOutputColumns(
  identityColumns: readonly string[],
  transient: readonly string[],
): string[] {
  return [
    ...valueChangeStateColumns(identityColumns),
    ...transient,
    VALUE_CHANGE_COLUMNS.before,
    VALUE_CHANGE_COLUMNS.output,
  ];
}

/**
 * Keeps the latest valid observation and compares it with the prior value,
 * including reversions. `carried` columns are stored with each identity;
 * `transient` columns come from the observations only and read NULL on a
 * row the prior state supplied.
 */
export function advanceValueChange(options: {
  prior: Table | null;
  observations: Table;
  groupBy: readonly string[];
  carried: readonly string[];
  transient: readonly string[];
  cutoffMs: number;
  initializing: boolean;
  signal: AbortSignal;
}): Table {
  const { prior, observations, groupBy, carried, transient, cutoffMs, initializing, signal } =
    options;
  const c = VALUE_CHANGE_COLUMNS;
  const names = valueChangeStateColumns([...groupBy, ...carried]);
  const rows = new Map<
    string,
    {
      row: unknown[];
      value: unknown;
      valueKey: string;
      time: number;
      before: unknown;
      changed: boolean;
    }
  >();
  for (const table of [prior, observations]) {
    if (table === null) {
      continue;
    }
    const keys = groupBy.map((name) => table.getChild(name).toArrow());
    const value = table.getChild(c.value);
    const columns = names.map((name) => table.getChild(name));
    for (let index = 0; index < table.numRows; index++) {
      signal.throwIfAborted();
      const currentValue = value.raw(index);
      if (currentValue === null) {
        continue;
      }
      const rawTime = table.getChild(c.time).raw(index);
      const time = rawTime instanceof Date ? rawTime.valueOf() : Number(rawTime);
      if (!Number.isFinite(time)) {
        throw new DetectionConfigError('value_change requires finite observation timestamps.');
      }
      if (time < cutoffMs) {
        continue;
      }
      const key = taggedRowKey(keys, index);
      const valueKey = taggedRowKey([value.toArrow()], index);
      const previous = rows.get(key);
      if (previous !== undefined && time < previous.time) {
        continue;
      }
      if (previous !== undefined && time === previous.time && valueKey !== previous.valueKey) {
        throw new DetectionConfigError(
          'value_change received conflicting values at the same observation timestamp.',
        );
      }
      rows.set(key, {
        row: [
          ...columns.map((column) => column.raw(index)),
          ...transient.map((name) =>
            table === observations ? table.getChild(name).raw(index) : null,
          ),
        ],
        value: currentValue,
        valueKey,
        time,
        before: previous === undefined ? currentValue : previous.value,
        changed:
          !initializing &&
          table === observations &&
          previous !== undefined &&
          valueKey !== previous.valueKey,
      });
    }
  }
  const values = [...rows.values()];
  const output = [...names, ...transient];
  return Table.fromArrays(
    {
      ...Object.fromEntries(
        output.map((name, index) => [name, values.map((entry) => entry.row[index])]),
      ),
      [c.before]: values.map((entry) => entry.before),
      [c.output]: values.map((entry) => entry.changed),
    },
    {
      types: {
        ...Object.fromEntries(output.map((name) => [name, observations.getChild(name).type])),
        [c.before]: observations.getChild(c.value).type,
        [c.output]: bool(),
      },
    },
  );
}
