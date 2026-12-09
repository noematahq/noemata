import type { FileLayerListing } from '../file_layer.ts';
import { isTombstone } from '../tree.ts';

/** A listing as a sorted plain object of path to hash, with `'deleted'` for a tombstone. */
export function serializeListing(listing: 'unchanged' | FileLayerListing): unknown {
  if (listing === 'unchanged') {
    return listing;
  }
  return Object.fromEntries(
    [...listing.tree.entries.values()]
      .map((entry) => [entry.path, isTombstone(entry) ? 'deleted' : entry.hash] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
