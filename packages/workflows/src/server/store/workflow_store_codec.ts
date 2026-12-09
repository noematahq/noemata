import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import {
  fromStateJSON,
  fromStepValueJSON,
  toStateJSON,
  toStepValueJSON,
  type StepValueJSON,
} from './step_value_json.ts';
import { parseWorkflowStateJSON } from './workflow_state_json.ts';
import type {
  WorkflowPosition,
  WorkflowSavedState,
  WorkflowStateReference,
} from './workflow_store.ts';
import { InvalidWorkflowStateError } from './workflow_store_errors.ts';

interface CurrentFile {
  format: 2;
  workflow_ref: string;
  last_attempted: string;
  updated_at_ms: number;
  version: number;
  state: WorkflowStateReference | null;
  /** Missing in older records. */
  continuing?: boolean;
  /** Missing in older records. */
  deleted?: { revision: string; title: string } | null;
}

interface SavedStateFile {
  format: 1;
  catch_up_from: string | null;
  entries: Record<string, StepValueJSON> | null;
  continuation: {
    definition_hash: string;
    window: WorkflowRunWindow | null;
    completed: StepValueJSON[];
    progress: StepValueJSON;
  } | null;
}

export function encodeWorkflowCurrent(position: WorkflowPosition): string {
  if (position.lastAttempted === null || position.updatedAtMs === null) {
    throw new InvalidWorkflowStateError(
      position.workflowRef,
      'Cannot publish an unadmitted workflow',
    );
  }
  return JSON.stringify({
    format: 2,
    workflow_ref: position.workflowRef,
    last_attempted: position.lastAttempted,
    updated_at_ms: position.updatedAtMs,
    version: position.version,
    state: position.state,
    continuing: position.continuing,
    deleted: position.deleted,
  } satisfies CurrentFile);
}

export function decodeWorkflowCurrent(
  text: string,
  path: string,
  revision: string,
): WorkflowPosition {
  const file = parseWorkflowStateJSON<CurrentFile>(text, path);
  if (
    file.format !== 2 ||
    typeof file.workflow_ref !== 'string' ||
    typeof file.last_attempted !== 'string' ||
    !Number.isFinite(Date.parse(file.last_attempted)) ||
    !Number.isSafeInteger(file.version) ||
    !Number.isSafeInteger(file.updated_at_ms)
  ) {
    throw new InvalidWorkflowStateError(path, 'Unsupported or corrupt current record');
  }
  if (file.state !== null) {
    if (
      !isPlainObject(file.state) ||
      !/^[0-9a-f]{64}$/.test(file.state.content_hash) ||
      !Number.isSafeInteger(file.state.created_at_ms) ||
      !Number.isSafeInteger(file.state.byte_length) ||
      file.state.byte_length < 0
    ) {
      throw new InvalidWorkflowStateError(path, 'Invalid state payload reference');
    }
  }
  const deleted = file.deleted ?? null;
  if (
    deleted !== null &&
    (!isPlainObject(deleted) ||
      typeof deleted.revision !== 'string' ||
      typeof deleted.title !== 'string')
  ) {
    throw new InvalidWorkflowStateError(path, 'Invalid deletion record');
  }
  return {
    workflowRef: file.workflow_ref,
    revision,
    lastAttempted: file.last_attempted,
    updatedAtMs: file.updated_at_ms,
    version: file.version,
    state: file.state,
    continuing: file.continuing === true,
    deleted: deleted === null ? null : { revision: deleted.revision, title: deleted.title },
  };
}

export function encodeWorkflowSavedState(saved: WorkflowSavedState): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      format: 1,
      catch_up_from: saved.catchUpFrom,
      entries: saved.state === null ? null : toStateJSON(saved.state.entries),
      continuation:
        saved.continuation === null
          ? null
          : {
              definition_hash: saved.continuation.definitionHash,
              window: saved.continuation.window,
              completed: saved.continuation.completed.map(toStepValueJSON),
              progress: toStepValueJSON(saved.continuation.progress),
            },
    } satisfies SavedStateFile),
  );
}

export function decodeWorkflowSavedState(text: string, path: string): WorkflowSavedState {
  const saved = parseWorkflowStateJSON<SavedStateFile>(text, path);
  if (
    saved.format !== 1 ||
    (saved.catch_up_from !== null &&
      (typeof saved.catch_up_from !== 'string' ||
        !Number.isFinite(Date.parse(saved.catch_up_from)))) ||
    (saved.entries !== null && !isPlainObject(saved.entries))
  ) {
    throw new InvalidWorkflowStateError(path, `Unsupported format ${saved.format}`);
  }
  if (saved.continuation !== null) {
    const continuation = saved.continuation;
    if (
      !isPlainObject(continuation) ||
      typeof continuation.definition_hash !== 'string' ||
      !Array.isArray(continuation.completed) ||
      !continuation.completed.every(isPlainObject) ||
      !isPlainObject(continuation.progress)
    ) {
      throw new InvalidWorkflowStateError(path, 'Invalid initialization progress');
    }
    if (
      continuation.window !== null &&
      (!isPlainObject(continuation.window) ||
        !Number.isFinite(Date.parse(continuation.window.from)) ||
        !Number.isFinite(Date.parse(continuation.window.to)) ||
        !Number.isFinite(continuation.window.interval_ms))
    ) {
      throw new InvalidWorkflowStateError(path, 'Invalid initialization window');
    }
  }
  return {
    catchUpFrom: saved.catch_up_from,
    state: saved.entries === null ? null : { entries: fromStateJSON(saved.entries) },
    continuation:
      saved.continuation === null
        ? null
        : {
            definitionHash: saved.continuation.definition_hash,
            window: saved.continuation.window,
            completed: saved.continuation.completed.map(fromStepValueJSON),
            progress: fromStepValueJSON(saved.continuation.progress),
          },
  };
}
