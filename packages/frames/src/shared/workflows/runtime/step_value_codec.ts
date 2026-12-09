import { toJSONSafe } from '@noemata/table/json_safe.ts';
import { Table } from '@noemata/table/table.ts';
import {
  tableAsDecoded,
  tableFromIPCBytes,
  tableToIPCBytes,
  type TableIPCMeta,
} from '@noemata/table/table_ipc.ts';
import type { StagedStateWrite } from './step_staging_context.ts';

/** The part of a table's metadata that a step value stores (see {@link encodeStepValue}). */
const STEP_TABLE_META: TableIPCMeta = 'without_source';

/**
 * Structured-clone-safe step output: Arrow IPC for tables, JSON-safe scalar
 * values, and recursively encoded state entries. State payloads base64-encode
 * Arrow bytes at the JSON storage boundary.
 *
 * The `entries` variant's optional `value` is a dual checkpoint: one
 * checkpoint carrying both a staged state write and the step's own output.
 * Absent on a pure state write (`@expr/step_state`), whose value channel is
 * its passthrough; `@expr/step` produces the dual form
 * ({@link encodeStagedStepValue}) when its execution staged entries through
 * `@expr/set_step_state` — the detection's alert machine carries its state
 * this way. Discriminate with `'entries' in x` before reading `value` — the
 * dual form carries both keys.
 *
 * `removed` lists the keys a staged write deletes from the run's exported
 * state; it is absent when the step removed nothing. Only detections stage
 * writes, and a detection runs as a single `@expr/detect` step, so a saved
 * continuation's `completed` list never holds a `removed` field. Staging
 * removals in an authored or multi-step workflow would change that and
 * require raising `oldest_served_schema_version`.
 */
export type EncodedStepValue =
  | { table: { ipc: Uint8Array } }
  | { value: unknown }
  | {
      entries: Record<string, EncodedStepValue>;
      removed?: readonly string[];
      value?: EncodedStepValue;
    };

/**
 * Encode a settled output for in-memory memoization and state publication.
 * Tables preserve column types and metadata through Arrow IPC, without their
 * provenance (`Table.source`): writing the provenance of an in-memory
 * execution prints and binds its SQL text, which no reader of a step value
 * reads. Other values use {@link toJSONSafe}; downstream steps consume
 * {@link settledStepValue}.
 */
export function encodeStepValue(value: unknown): EncodedStepValue {
  if (value instanceof Table) {
    return { table: { ipc: tableToIPCBytes(value, STEP_TABLE_META) } };
  }
  return { value: toJSONSafe(value) };
}

/**
 * The dual `{ entries, removed, value }` checkpoint: a step whose execution
 * staged state writes (`@expr/set_step_state` through the step's staging
 * buffer) persists this instead of the bare value. Each `set` value encodes
 * recursively, so a `Table` entry rides as Arrow IPC; each `remove` key is
 * listed in `removed`.
 */
export function encodeStagedStepValue(
  writes: Record<string, StagedStateWrite>,
  value: EncodedStepValue,
): EncodedStepValue {
  const entries: Record<string, EncodedStepValue> = {};
  const removed: string[] = [];
  for (const [key, write] of Object.entries(writes)) {
    if ('set' in write) {
      entries[key] = encodeStepValue(write.set);
    } else {
      removed.push(key);
    }
  }
  return { entries, ...(removed.length > 0 && { removed }), value };
}

/**
 * The value that downstream steps receive from a step that settled with
 * `value` and checkpointed it as `encoded`, which holds the bare encoding of
 * `value` (or the dual form around it). The result equals
 * `decodeStepValue(encoded)`, so a resumed run and a straight-through run see
 * identical inputs. A table keeps its Arrow columns instead of decoding them
 * from the checkpoint's IPC bytes.
 */
export function settledStepValue(value: unknown, encoded: EncodedStepValue): unknown {
  return value instanceof Table ? tableAsDecoded(value, STEP_TABLE_META) : decodeStepValue(encoded);
}

/**
 * The live value a checkpoint re-materializes as: a table re-lifts from its
 * IPC bytes (operators demand one), anything else decodes verbatim. A step
 * that just computed its value emits {@link settledStepValue}, which equals
 * this decode. The `entries` envelope is not a
 * value — `@expr/step_state` decodes the per-key values inside it.
 */
export function decodeStepValue(encoded: EncodedStepValue): unknown {
  if ('table' in encoded) {
    return tableFromIPCBytes(encoded.table.ipc);
  }
  if ('entries' in encoded) {
    if (encoded.value !== undefined) {
      return decodeStepValue(encoded.value);
    }
    throw new TypeError(
      'An { entries } checkpoint is a state-write envelope, not a value; decode its per-key values instead.',
    );
  }
  return encoded.value;
}
