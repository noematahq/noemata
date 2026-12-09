import { statSync } from 'node:fs';
import type { DiskWorkspaceMode } from './local_workspace_root_errors.ts';
import { LocalWorkspaceRootUnavailableError } from './local_workspace_root_errors.ts';

/**
 * Throws at boot when the project directory of a disk-backed `fs` mode is not
 * an accessible directory. The disk layer reads the *server's* filesystem, so
 * a missing project directory almost always means that the server does not
 * run on the same host as the project. Neither mode works in that
 * configuration. The error includes `mode`, so its message refers to the
 * configured mode.
 */
export function assertLocalWorkspaceRoot(mode: DiskWorkspaceMode, root: string): void {
  let isDirectory: boolean;
  try {
    isDirectory = statSync(root).isDirectory();
  } catch (cause) {
    throw new LocalWorkspaceRootUnavailableError(mode, root, { cause });
  }
  if (!isDirectory) {
    throw new LocalWorkspaceRootUnavailableError(mode, root);
  }
}
