import type { WatchableFileLayer, WritableFileLayer } from '../../shared/file_layer/file_layer.ts';
import { listingToken } from '../../shared/file_layer/listing_token.ts';
import { DRAFT_FILES } from '../../shared/file_layer/file_layer.ts';
import type { DiskLayer } from './disk_layer.ts';

/**
 * Returns a layer that lists every checkout file for readers without a
 * deployment layer. It lists through {@link DiskLayer.listAll} and reads and
 * writes through `disk`.
 */
export function checkoutLayer(disk: DiskLayer): WritableFileLayer & WatchableFileLayer {
  return {
    id: disk.id,
    serves: disk.serves,
    writes: disk.writes,
    async list(scope, known, signal) {
      const tree = await disk.listAll(scope, signal);
      const token = listingToken(tree);
      return token === known ? 'unchanged' : { tree, token };
    },
    read: (entries, signal) => disk.read(entries, signal),
    apply: (mutations, signal) => disk.apply(mutations, signal),
    watch: (listener) => disk.watch(listener),
  };
}

/** The paths of every file in the checkout that a draft can contain, local files included. */
export async function checkoutPaths(disk: DiskLayer, signal: AbortSignal): Promise<string[]> {
  const tree = await disk.listAll(DRAFT_FILES, signal);
  return [...tree.entries.keys()];
}
