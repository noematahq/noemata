import type { FileStoreClient } from '../file_store/file_store_client.ts';
import { NOT_DELETED } from '../file_store/file_store_deletion.ts';
import { REPO_NAMESPACE } from '../file_store/file_store_namespace.ts';
import type { FileStoreOperation } from '../file_store/file_store_operation.ts';
import type { FileScope } from '../file_layer/file_layer.ts';
import type { Tree } from '../file_layer/tree.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { RevisionTreeStore } from './revision_tree_store.ts';

/**
 * Revision trees as version rows of a file store: the tree of revision `id` is
 * the set of rows with `namespace = 'repository'` and `version = id`.
 */
export class FileStoreRevisionTrees implements RevisionTreeStore {
  private readonly fileStore: FileStoreClient;

  constructor(options: { fileStore: FileStoreClient }) {
    this.fileStore = options.fileStore;
  }

  /**
   * One `bulk` call: a `write` for each changed file, and a `version` operation
   * for each other entry, which adds a row that refers to stored contents.
   */
  async write(
    id: string,
    tree: readonly FileEntry[],
    changed: readonly File[],
    signal: AbortSignal,
  ): Promise<void> {
    const written = new Set(changed.map((file) => file.path));
    const operations: FileStoreOperation[] = [
      ...changed.map((file): FileStoreOperation => ({
        write: {
          path: file.path,
          hash: file.hash,
          contents: file.contents,
          condition: { always: {} },
          namespace: REPO_NAMESPACE,
          version: id,
        },
      })),
      ...tree
        .filter((entry) => !written.has(entry.path))
        .map((entry): FileStoreOperation => ({
          version: {
            path: entry.path,
            hash: entry.hash,
            namespace: REPO_NAMESPACE,
            version: id,
          },
        })),
    ];
    signal.throwIfAborted();
    if (operations.length > 0) {
      await this.fileStore.bulk(operations, true, signal);
    }
  }

  async list(id: string, scope: FileScope, signal: AbortSignal): Promise<Tree> {
    const { items } = await this.fileStore.find(
      {
        patterns: scope.patterns,
        exclude: scope.exclude,
        namespace: REPO_NAMESPACE,
        version: id,
        deletions: NOT_DELETED,
      },
      signal,
    );
    return {
      entries: new Map(
        items.map(({ entry }) => [entry.path, { path: entry.path, hash: entry.hash }]),
      ),
    };
  }

  read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    return this.fileStore.readRevisions(REPO_NAMESPACE, entries, signal);
  }
}
