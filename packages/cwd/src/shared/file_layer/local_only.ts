import { isLocalPath, LOCAL_FILE_PATTERNS } from '../file_store/local_path.ts';
import { isWatchable, type FileLayer, type WatchableFileLayer } from './file_layer.ts';
import type { TreeEntry } from './tree.ts';

/** Returns a layer that lists only local paths from `layer`. */
export function localOnly(layer: FileLayer): FileLayer {
  return {
    id: `local(${layer.id})`,
    serves: { patterns: LOCAL_FILE_PATTERNS, exclude: [] },
    async list(scope, known, signal) {
      const listing = await layer.list(scope, known, signal);
      if (listing === 'unchanged') {
        return listing;
      }
      const entries = new Map<string, TreeEntry>();
      for (const [path, entry] of listing.tree.entries) {
        if (isLocalPath(path)) {
          entries.set(path, entry);
        }
      }
      return { tree: { entries }, token: listing.token };
    },
    read: (entries, signal) => layer.read(entries, signal),
    // A change of the inner layer is a change of this one: the listing is derived from it.
    ...(isWatchable(layer)
      ? { watch: (listener: Parameters<WatchableFileLayer['watch']>[0]) => layer.watch(listener) }
      : {}),
  };
}
