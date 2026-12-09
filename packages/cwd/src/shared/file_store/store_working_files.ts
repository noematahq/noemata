import { PUBLISHED_FILES } from '../file_layer/file_layer.ts';
import type { FileEntry } from '../file_system/file.ts';
import { WorkingDirectoryLayer } from '../file_layer/working_directory_layer.ts';
import { NOT_DELETED, SOFT_DELETED } from './file_store_deletion.ts';
import type { FileStoreClient } from './file_store_client.ts';
import { REPO_NAMESPACE, SHARED_NAMESPACE } from './file_store_namespace.ts';
import { FileStoreWorkingDirectory } from './file_store_working_directory.ts';
import { LOCAL_FILE_PATTERNS } from './local_path.ts';
import { VERSION_MUTABLE } from './file_store_version.ts';

/** Working files in a store before its deployment has revisions. */
export interface StoreWorkingFiles {
  /** Publishable files that generation 0 adopts as its tree. */
  published: FileEntry[];
  /** Sorted paths of local files in every namespace; revisions exclude these files. */
  local: string[];
}

/**
 * Lists publishable files from the mutable `shared` and `repository`
 * namespaces before the deployment has revisions. The `shared` row takes
 * precedence when both namespaces contain a path. Area files and soft-deleted
 * files are excluded. Local file paths are listed from every namespace,
 * including user namespaces.
 */
export async function listStoreWorkingFiles(
  fileStore: FileStoreClient,
  signal: AbortSignal,
): Promise<StoreWorkingFiles> {
  const [working, locals] = await Promise.all([
    fileStore.find(
      {
        patterns: PUBLISHED_FILES.patterns,
        exclude: PUBLISHED_FILES.exclude,
        namespace: [SHARED_NAMESPACE, REPO_NAMESPACE],
        version: VERSION_MUTABLE,
        deletions: SOFT_DELETED,
      },
      signal,
    ),
    fileStore.find(
      {
        patterns: LOCAL_FILE_PATTERNS,
        exclude: [],
        namespace: null,
        version: VERSION_MUTABLE,
        deletions: NOT_DELETED,
      },
      signal,
    ),
  ]);
  // The ranked listing drops soft-deleted rows before it ranks namespaces, so
  // soft deletes are requested to win their path and are dropped here.
  const published = working.items.flatMap(({ entry }) =>
    'deleted' in entry ? [] : [{ path: entry.path, hash: entry.hash }],
  );
  const local = [...new Set(locals.items.map(({ entry }) => entry.path))].sort();
  return { published, local };
}

/**
 * Returns a layer that reads the store's working files by path and hash: the
 * mutable rows of the `shared` namespace over the `repository` namespace.
 */
export function storeWorkingFilesLayer(fileStore: FileStoreClient): WorkingDirectoryLayer {
  return new WorkingDirectoryLayer({
    id: 'store_working_files',
    directory: new FileStoreWorkingDirectory({ fileStore }),
    scope: PUBLISHED_FILES,
  });
}
