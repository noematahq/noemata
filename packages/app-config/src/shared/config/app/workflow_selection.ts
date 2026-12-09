import { draftsOnDisk, type FSConfig } from './fs_config.ts';
import { UnsupportedWorkflowSelectionError } from './workflow_selection_errors.ts';
import type { WorkflowSelection, WorkflowsConfig } from './workflows_config.ts';

/**
 * Returns the workflows the scheduler runs: `workflows.selection`, or by
 * default `all` under `fs.local`, `local` under `fs.remote` with `disk: true`,
 * and `non_local` under other `fs.remote` configurations. It throws
 * {@link UnsupportedWorkflowSelectionError} when `fs.remote` uses `all` or
 * uses `local` with a store draft.
 */
export function resolveWorkflowSelection(config: {
  fs: FSConfig;
  workflows: WorkflowsConfig;
}): WorkflowSelection {
  if (!('remote' in config.fs)) {
    return config.workflows.selection ?? 'all';
  }
  const disk = draftsOnDisk(config.fs);
  const selection = config.workflows.selection ?? (disk ? 'local' : 'non_local');
  if (selection === 'all' || (selection === 'local' && !disk)) {
    throw new UnsupportedWorkflowSelectionError(selection);
  }
  return selection;
}

/**
 * Throws {@link UnsupportedWorkflowSelectionError} when this instance
 * schedules workflows with a selection it cannot run. An instance that
 * schedules nothing never reads its selection.
 */
export function checkWorkflowSelectionAtStartup(config: {
  fs: FSConfig;
  workflows: WorkflowsConfig;
}): void {
  if (config.workflows.enabled === true) {
    resolveWorkflowSelection(config);
  }
}
