import type { WorkflowSelection } from './workflows_config.ts';

/**
 * An unsupported workflow selection for an `fs.remote` project.
 */
export class UnsupportedWorkflowSelectionError extends Error {
  readonly selection: Exclude<WorkflowSelection, 'non_local'>;

  constructor(selection: Exclude<WorkflowSelection, 'non_local'>) {
    super(
      selection === 'all'
        ? 'workflows.selection "all" is not supported under fs.remote. Set it to "non_local". To run local workflows, set fs.remote.disk to true and workflows.selection to "local".'
        : 'workflows.selection "local" requires fs.remote.disk: true. Set fs.remote.disk to true, or set workflows.selection to "non_local".',
    );
    this.name = 'UnsupportedWorkflowSelectionError';
    this.selection = selection;
  }

  static is(error: unknown): error is UnsupportedWorkflowSelectionError {
    return error instanceof UnsupportedWorkflowSelectionError;
  }
}
