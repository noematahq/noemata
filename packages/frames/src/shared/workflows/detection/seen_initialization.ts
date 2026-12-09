import { Table } from '@noemata/table/table.ts';
import { taggedRowKey } from '@noemata/table/ops/_row_key.ts';
import type { Table as IdentityTable } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { SEEN_STATE_COLUMNS } from './seen_state.ts';
import { initializeIdentity } from './identity_initialization.ts';

/** Initialize a seen set with the shared durable identity checkpoint. */
export function initializeSeen(
  options: Omit<Parameters<typeof initializeIdentity>[0], 'merge'> & { groupBy: readonly string[] },
): Promise<IdentityTable> {
  return initializeIdentity({
    ...options,
    merge: (prior, batch) => mergeSeenSeed(prior, batch, options.groupBy, options.signal),
  });
}

/** Union seed identities without counting slices as occurrences; preserve the complete sighting span. */
export function mergeSeenSeed(
  prior: Table | null,
  batch: Table,
  groupBy: readonly string[],
  signal: AbortSignal,
): Table {
  if (prior === null || prior.numRows === 0) {
    return batch;
  }
  if (batch.numRows === 0) {
    return prior;
  }
  const names = batch.names;
  if (prior.names.join('\0') !== names.join('\0')) {
    throw new DetectionConfigError(
      'identity initialization source columns changed between batches.',
    );
  }
  const first = names.indexOf(SEEN_STATE_COLUMNS.firstSeen);
  const last = names.indexOf(SEEN_STATE_COLUMNS.lastSeen);
  if (first < 0 || last < 0) {
    throw new DetectionConfigError(
      'identity initialization requires first_seen and last_seen columns.',
    );
  }
  const merged = new Map<string, unknown[]>();
  for (const table of [prior, batch]) {
    const keys = groupBy.map((name) => table.getChild(name).toArrow());
    const columns = names.map((name) => table.getChild(name));
    for (let index = 0; index < table.numRows; index += 1) {
      signal.throwIfAborted();
      const key = taggedRowKey(keys, index);
      const values = columns.map((column) => column.raw(index));
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, values);
      } else {
        existing[first] = extremum(existing[first], values[first], false);
        existing[last] = extremum(existing[last], values[last], true);
      }
    }
  }
  const rows = [...merged.values()];
  return Table.fromArrays(
    Object.fromEntries(names.map((name, index) => [name, rows.map((row) => row[index])])),
    {
      types: Object.fromEntries(batch.fields().map((field) => [field.name, field.type])),
    },
  )
    .withMeta(batch.meta)
    .withColumnMeta(batch.columnMeta);
}

function extremum(left: unknown, right: unknown, maximum: boolean): unknown {
  if (left === null) {
    return right;
  }
  if (right === null) {
    return left;
  }
  const a = timestamp(left);
  const b = timestamp(right);
  return (maximum ? b > a : b < a) ? right : left;
}

function timestamp(value: unknown): number | bigint {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  throw new DetectionConfigError(
    'identity sighting timestamps must be temporal or numeric values.',
  );
}
