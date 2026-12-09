import type { FileContents } from '@noemata/cwd/file_system';
import type { WorkspaceCatalogs } from '../../catalog/workspace_catalogs.ts';

/**
 * The workspace a workflow run reads: its catalogs, and the files that
 * `@expr/from_arrow`, `@expr/from_csv`, `@expr/from_json` and `@block/md`
 * read. Frame stores implement this interface.
 */
export interface WorkflowWorkspace extends WorkspaceCatalogs {
  /**
   * Reads the current contents of the workspace file at `path`. Throws
   * `FileNotFoundError` when the workspace holds no file at `path`.
   */
  read(path: string): Promise<FileContents>;
}
