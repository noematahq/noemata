import type { FileScope } from '../file_layer/file_layer.ts';
import type { Tree } from '../file_layer/tree.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';

/**
 * Stores the file trees of deployment revisions. Contents are addressed by
 * path and hash, so an entry that several revisions share is stored once, and
 * a read does not name a revision.
 */
export interface RevisionTreeStore {
  /**
   * Stores `tree` as the tree of revision `id`. `changed` holds the contents of
   * the entries that no earlier revision stored. Repeating the call leaves the
   * same state.
   */
  write(
    id: string,
    tree: readonly FileEntry[],
    changed: readonly File[],
    signal: AbortSignal,
  ): Promise<void>;
  /** The entries of revision `id` that `scope` selects. */
  list(id: string, scope: FileScope, signal: AbortSignal): Promise<Tree>;
  /**
   * Reads the contents of entries that are in a revision. Any other entry is not
   * found. Results keep the order of `entries`.
   */
  read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]>;
}
