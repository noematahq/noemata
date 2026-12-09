import type { FileScope } from '@noemata/cwd/file_layer';
import type { Tree, TreeEntry } from '@noemata/cwd/file_layer/tree';

/**
 * A cache of the deployment's revision listings, keyed by revision id and file
 * scope. The tree of a revision never changes, so an entry is never out of
 * date.
 */
export interface RevisionTreeCache {
  getTree(revision: string, scope: FileScope, signal: AbortSignal): Promise<Tree<TreeEntry> | null>;
  putTree(
    revision: string,
    scope: FileScope,
    tree: Tree<TreeEntry>,
    signal: AbortSignal,
  ): Promise<void>;
}
