import { base64ToUint8Array, uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';

/**
 * JSON representation of an {@link EncodedStepValue}. Arrow IPC bytes use
 * base64 encoding.
 */
export type StepValueJSON =
  | { table: { ipc: string } }
  | { value: unknown }
  | {
      entries: Record<string, StepValueJSON>;
      removed?: readonly string[];
      value?: StepValueJSON;
    };

export function toStepValueJSON(value: EncodedStepValue): StepValueJSON {
  if ('table' in value) {
    return { table: { ipc: uint8ArrayToBase64(value.table.ipc) } };
  }
  if ('entries' in value) {
    return {
      entries: toStateJSON(value.entries),
      ...(value.removed !== undefined && { removed: value.removed }),
      ...(value.value !== undefined && { value: toStepValueJSON(value.value) }),
    };
  }
  return value;
}

export function fromStepValueJSON(json: StepValueJSON): EncodedStepValue {
  if ('table' in json) {
    return { table: { ipc: base64ToUint8Array(json.table.ipc) } };
  }
  if ('entries' in json) {
    return {
      entries: fromStateJSON(json.entries),
      ...(json.removed !== undefined && { removed: json.removed }),
      ...(json.value !== undefined && { value: fromStepValueJSON(json.value) }),
    };
  }
  return json;
}

export function toStateJSON(
  entries: Record<string, EncodedStepValue>,
): Record<string, StepValueJSON> {
  return Object.fromEntries(
    Object.entries(entries).map(([key, value]) => [key, toStepValueJSON(value)]),
  );
}

export function fromStateJSON(
  entries: Record<string, StepValueJSON>,
): Record<string, EncodedStepValue> {
  return Object.fromEntries(
    Object.entries(entries).map(([key, value]) => [key, fromStepValueJSON(value)]),
  );
}
