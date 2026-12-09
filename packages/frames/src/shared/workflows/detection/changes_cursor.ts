import type { DataType } from '@uwdata/flechette';
import { toArrowDataType } from '@noemata/frames-schema/values/arrow_type_spec.ts';
import { Table } from '@noemata/table/table.ts';

/** The run-state key the detect step's checkpoint carries the change cursors under. */
export const CHANGES_STATE_KEY = 'noemata.changes';

/**
 * Columns of the persisted cursor table beside the group dimensions: one row
 * per series, with the boundary of its last recorded change as an epoch
 * millisecond `Int64`. The cursor queries (`changes_query.ts`) compare and
 * advance it with plain arithmetic in every dialect. `Int64` matches
 * ClickHouse's `toUnixTimestamp64Milli`, which the `epoch_millis` shape
 * lowers to, so `composeLatestBoundaries` and `composeAdvancedCursors` join
 * the two sides without a type mismatch.
 */
export const CHANGES_CURSOR_COLUMNS = {
  cursor: 'cursor',
} as const;

/** An empty cursor table with the group dimensions typed as the series types them. */
export function emptyChangesCursors(groupTypes: Readonly<Record<string, DataType>>): Table {
  const names = [...Object.keys(groupTypes), CHANGES_CURSOR_COLUMNS.cursor];
  return Table.fromArrays(Object.fromEntries(names.map((name) => [name, []])), {
    types: { ...groupTypes, [CHANGES_CURSOR_COLUMNS.cursor]: toArrowDataType('int64') },
  });
}

/**
 * Columns the variant's queries carry beside the findings: the series value
 * in the bucket query, the detector's `provisional` flag (read to drop
 * unsettled findings), the change bucket, and the bucket as epoch
 * milliseconds for the cursor queries to compare. The names are reserved and
 * never reach the output. The series value is a plain identifier because
 * `@expr/changes` reads a dotted name as a computed expression and would
 * project it a second time.
 */
export const CHANGES_INTERNAL_COLUMNS = {
  value: 'changes_value',
  provisional: 'noemata.internal.changes.provisional',
  bucket: 'noemata.internal.changes.bucket',
  boundaryMs: 'noemata.internal.changes.boundary_ms',
} as const;
