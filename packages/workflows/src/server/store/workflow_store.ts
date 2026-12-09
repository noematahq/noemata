import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';

interface WorkflowState {
  entries: Record<string, EncodedStepValue>;
}

/** A deliberately completed batch; failed attempts never replace this progress. */
interface WorkflowContinuation {
  definitionHash: string;
  window: WorkflowRunWindow | null;
  completed: EncodedStepValue[];
  progress: EncodedStepValue;
}

export interface WorkflowSavedState {
  state: WorkflowState | null;
  continuation: WorkflowContinuation | null;
  /** The baseline end to include on the first occurrence after initialization completes. */
  catchUpFrom: string | null;
}

/** Immutable state payload in the workflow-state area. */
export interface WorkflowStateReference {
  created_at_ms: number;
  content_hash: string;
  byte_length: number;
}

export interface WorkflowPosition {
  workflowRef: string;
  revision: string | null;
  lastAttempted: string | null;
  updatedAtMs: number | null;
  version: number;
  state: WorkflowStateReference | null;
  /** Whether `lastAttempted` has a committed continuation awaiting admission. */
  continuing: boolean;
  /**
   * Set by the publication that deleted the workflow from the shared
   * deployment: the revision id and the workflow's title. While the scheduler
   * no longer lists the workflow, it retires the workflow's open alerts and
   * clears this field. Admission clears it as well.
   */
  deleted: WorkflowDeletion | null;
}

export interface WorkflowDeletion {
  revision: string;
  title: string;
}

/** A shared workflow that a publication deleted. */
export interface WorkflowDeletionMark extends WorkflowDeletion {
  workflowRef: string;
}

export type WorkflowStoreResult<T> = { success: T } | { error: Error };

export interface WorkflowAdmission {
  position: WorkflowPosition;
  occurrence: string;
  version: number;
}

export interface WorkflowCommit extends WorkflowSavedState {
  position: WorkflowPosition;
  signal: AbortSignal;
}

/** Current deployment state, with one CAS boundary for admission and successful publication. */
export interface WorkflowStore {
  read(refs: readonly string[]): Promise<Array<WorkflowStoreResult<WorkflowPosition>>>;
  load(
    positions: readonly WorkflowPosition[],
  ): Promise<Array<WorkflowStoreResult<WorkflowSavedState>>>;
  /** Consumes occurrences before execution. A refused admission must not execute. */
  admit(
    admissions: readonly WorkflowAdmission[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>>;
  /** Publishes while the admission remains current, preserving a deletion record added during execution. */
  commit(commits: readonly WorkflowCommit[]): Promise<Array<WorkflowStoreResult<WorkflowPosition>>>;
  /** Every current position in the store. */
  list(): Promise<WorkflowPosition[]>;
  /**
   * Records each deletion on the workflow's position, retrying a position that
   * a concurrent run replaced. Returns `true` for a marked position, and
   * `false` for a workflow that has no position.
   */
  markDeleted(marks: readonly WorkflowDeletionMark[]): Promise<Array<WorkflowStoreResult<boolean>>>;
}

export function workflowStoreValue<T>(result: WorkflowStoreResult<T>): T {
  if ('error' in result) {
    throw result.error;
  }
  return result.success;
}
