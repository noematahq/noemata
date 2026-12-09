import type { File } from '@noemata/cwd/file_system';
import {
  workflowStoreValue,
  type WorkflowStore,
} from '@noemata/workflows/server/store/workflow_store.ts';
import { UpgradeError } from './upgrade_errors.ts';

/**
 * Rejects pending continuations before hashes change. With `requireStopped`,
 * also requires the operator's confirmation that runners are stopped.
 */
export async function assertWorkflowsDrained(options: {
  files: readonly File[];
  store: WorkflowStore;
  confirmWorkflowsStopped: boolean;
  /** `false` only before the upgrade has shown its plan. */
  requireStopped: boolean;
}): Promise<void> {
  const positions = await options.store.list();
  const saved = (await options.store.load(positions)).map(workflowStoreValue);
  const pending = positions.filter(
    (position, index) => position.continuing || saved[index]!.continuation !== null,
  );
  if (pending.length > 0) {
    throw new UpgradeError(
      `This upgrade can change workflow definitions and invalidate saved continuations. These workflows have unfinished continuations:\n${pending.map(({ workflowRef }) => workflowRef).join('\n')}\nFinish these runs on the previous build, then stop every workflow runner before upgrading. Do not delete their state.`,
    );
  }
  if (
    options.requireStopped &&
    !options.confirmWorkflowsStopped &&
    (positions.length > 0 ||
      options.files.some(({ path }) => /\.workflows(?:\.overrides)?\.json$/.test(path)))
  ) {
    throw new UpgradeError(
      'This upgrade can change workflow definitions and saved state. Unfinished runs may no longer resume, and running processes could write incompatible state during the upgrade. Let active runs and continuations finish on the current build, then stop every runner connected to this deployment, including local runners. Retry with --confirm-workflows-stopped; this flag confirms that you stopped the runners and does not stop them for you. Keep runners stopped until the upgrade completes, then restart them on a compatible build.',
    );
  }
}
