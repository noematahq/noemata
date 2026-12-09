import { FileNotFoundError, type FileContents } from '@noemata/cwd/file_system';
import type { WorkspaceCatalogs } from '../catalog/workspace_catalogs.ts';
import type { WorkflowWorkspace } from '../workflows/runtime/workflow_workspace.ts';
import { workspaceCatalogs } from './workspace_catalogs.ts';

/**
 * Returns a workflow workspace with the given catalog listings and files,
 * keyed by workspace path. Reading any other path throws `FileNotFoundError`.
 */
export function workflowWorkspace(
  listings: Partial<Omit<WorkspaceCatalogs, 'subscribe'>>,
  files: Readonly<Record<string, FileContents>> = {},
): WorkflowWorkspace {
  return {
    ...workspaceCatalogs(listings),
    read: async (path) => {
      const contents = files[path];
      if (contents === undefined) {
        throw new FileNotFoundError(path);
      }
      return contents;
    },
  };
}
