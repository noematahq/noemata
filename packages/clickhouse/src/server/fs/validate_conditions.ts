import { NOT_DELETED } from '@noemata/cwd/file_store';
import { StaleContentError } from '@noemata/cwd/file_system';
import type {
  DeleteSlotWithVersion,
  ErroredSlot,
  WriteSlotWithVersion,
} from './clickhouse_file_store_operation.ts';
import type { FileVersionRow } from './file_store_tables.ts';

/**
 * Returns the current hash if the row represents live content, or `null` for
 * a missing or soft-deleted row. Used by condition validation.
 */
function liveHash(row: FileVersionRow | null): string | null {
  if (!row || row.deletion !== NOT_DELETED) {
    return null;
  }
  return row.hash;
}

/** A write slot whose preflight condition (if any) has been validated. */
export type PreflightedWriteSlot = WriteSlotWithVersion;
export type PreflightedDeleteSlot = DeleteSlotWithVersion;

export function isPreflighted<S extends PreflightedWriteSlot | PreflightedDeleteSlot>(
  slot: S | ErroredSlot,
): slot is S {
  return !('error' in slot);
}

export function validatePreflightConditions(args: {
  writes: Array<WriteSlotWithVersion | ErroredSlot>;
  deletes: DeleteSlotWithVersion[];
}): {
  writes: Array<PreflightedWriteSlot | ErroredSlot>;
  deletes: Array<PreflightedDeleteSlot | ErroredSlot>;
} {
  return {
    writes: args.writes.map((slot) => validateCondition(slot)),
    deletes: args.deletes.map((slot) => validateCondition(slot)),
  };
}

function validateCondition<S extends WriteSlotWithVersion | DeleteSlotWithVersion>(
  slot: S | ErroredSlot,
): S | ErroredSlot {
  if ('error' in slot) {
    return slot;
  }
  const cond = slot.op.condition;
  if ('always' in cond) {
    return slot;
  }
  const currentHash = liveHash(slot.versionRow);
  if ('ifAbsent' in cond) {
    // Create-only: any live content at the path fails the write.
    if (currentHash !== null) {
      return {
        index: slot.index,
        error: new StaleContentError(slot.op.path, null, currentHash),
      };
    }
    return slot;
  }
  if (currentHash !== cond.ifMatch) {
    return {
      index: slot.index,
      error: new StaleContentError(slot.op.path, cond.ifMatch, currentHash),
    };
  }
  return slot;
}
