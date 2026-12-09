import type { DataType } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { EncodedStepValue } from '../runtime/step_value_codec.ts';
import { decodeStepValue } from '../runtime/step_value_codec.ts';

/**
 * Decode a carried-state entry as a {@link Table}, or return `null` when
 * the key is not carried. The runtime reserves `noemata.*` state keys, so
 * a non-table entry is state carried from before this workflow became a
 * detection — {@link subject} names what the shape should be so the error
 * points at the remedy rather than at a bare type mismatch. A table that
 * lacks one of `requiredColumns` was written by another layout of the
 * detection (another group_by, or a value it did not store), and fails with
 * the same remedy.
 */
export function readCarriedTable(options: {
  state: Record<string, EncodedStepValue> | null;
  key: string;
  subject: string;
  requiredColumns: readonly string[];
}): Table | null {
  const encoded = options.state?.[options.key];
  if (encoded === undefined) {
    return null;
  }
  const decoded = decodeStepValue(encoded);
  if (!(decoded instanceof Table)) {
    throw new DetectionConfigError(
      `the carried "${options.key}" state entry is not ${options.subject}; bump the workflow's version to restart from empty state.`,
    );
  }
  const missing = options.requiredColumns.filter((name) => !decoded.hasColumn(name));
  if (missing.length > 0) {
    throw new DetectionConfigError(
      `the carried "${options.key}" state table has no "${missing.join('", "')}" column, so it was written by another layout of the detection; bump the workflow's version to restart from empty state.`,
    );
  }
  return decoded;
}

/**
 * The group columns' Arrow types, read off `table` so a sibling table
 * types them the same. Column names not present on `table` are dropped;
 * the caller decides whether that is fatal.
 */
export function groupTypesOf(table: Table, groupBy: readonly string[]): Record<string, DataType> {
  return Object.fromEntries(
    table
      .fields()
      .filter((field) => groupBy.includes(field.name))
      .map((field) => [field.name, field.type]),
  );
}
