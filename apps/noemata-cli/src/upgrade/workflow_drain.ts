import type { File } from '@noemata/cwd/file_system';
import {
  workflowStoreValue,
  type WorkflowPosition,
  type WorkflowSavedState,
  type WorkflowStore,
} from '@noemata/workflows/server/store/workflow_store.ts';
import { UpgradeError } from './upgrade_errors.ts';

/** A workflow whose baseline initialization has saved progress. */
export interface InitializingWorkflow {
  position: WorkflowPosition;
  saved: WorkflowSavedState;
}

/**
 * Returns workflows with saved continuations, sorted by workflow ref. Detectors
 * use continuations only while building a baseline, and record nothing until
 * initialization completes.
 */
export async function initializingWorkflows(store: WorkflowStore): Promise<InitializingWorkflow[]> {
  const positions = await store.list();
  const saved = (await store.load(positions)).map(workflowStoreValue);
  return positions
    .map((position, index) => ({ position, saved: saved[index]! }))
    .filter(({ position, saved }) => position.continuing || saved.continuation !== null)
    .sort((a, b) => a.position.workflowRef.localeCompare(b.position.workflowRef));
}

/**
 * Clears saved initialization progress so detectors build their baselines
 * again on this build. The upgrade may change workflow definitions or the
 * continuation format. Runners must be stopped; if a runner replaces a
 * position after it is listed, the commit fails.
 */
export async function discardInitializationProgress(
  store: WorkflowStore,
  signal: AbortSignal,
): Promise<void> {
  const initializing = await initializingWorkflows(store);
  const results = await store.commit(
    initializing.map(({ position, saved }) => ({
      position,
      state: saved.state,
      continuation: null,
      catchUpFrom: saved.catchUpFrom,
      signal,
    })),
  );
  const failed = initializing.flatMap(({ position }, index) => {
    const result = results[index]!;
    return 'error' in result ? [{ ref: position.workflowRef, error: result.error }] : [];
  });
  if (failed.length > 0) {
    throw new UpgradeError(
      `The upgrade could not discard the initialization progress of these workflows:\n${failed.map(({ ref, error }) => `${ref}: ${error.message}`).join('\n')}\nStop every workflow runner and run \`noemata upgrade\` again.`,
      { cause: new AggregateError(failed.map(({ error }) => error)) },
    );
  }
}

/**
 * Requires the operator's confirmation that runners are stopped when the
 * deployment has workflow state or the upgrade's files declare workflows.
 */
export async function assertWorkflowsStopped(options: {
  files: readonly File[];
  store: WorkflowStore;
  confirmWorkflowsStopped: boolean;
}): Promise<void> {
  if (options.confirmWorkflowsStopped) {
    return;
  }
  const positions = await options.store.list();
  if (
    positions.length > 0 ||
    options.files.some(({ path }) => /\.workflows(?:\.overrides)?\.json$/.test(path))
  ) {
    throw new UpgradeError(
      'This upgrade can change workflow definitions and saved state. Unfinished runs may no longer resume, and running processes could write incompatible state during the upgrade. Let active runs finish on the current build, then stop every runner connected to this deployment, including local runners. Retry with --confirm-workflows-stopped; this flag confirms that you stopped the runners and does not stop them for you. Keep runners stopped until the upgrade completes, then restart them on a compatible build.',
    );
  }
}
