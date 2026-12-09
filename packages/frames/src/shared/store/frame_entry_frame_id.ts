import { encodeFrameIdSegments } from './frame_id.ts';
import { resolveFrameLinkTarget } from './link_target.ts';
import type { FrameEntry } from './frame_store_types.ts';

/**
 * The frame id a catalog entry resolves to — its route with
 * `params` substituted (`services/{ServiceName}` +
 * `{ ServiceName: 'checkout' }` → `services/checkout`). Equal to the id itself
 * for a direct frame.
 *
 * This is the entry's identity across surfaces: what a notebook cell binds to,
 * what a search result shows beneath its title, and what the frames home page
 * dedupes recents against.
 */
export function frameEntryFrameId(entry: FrameEntry): string {
  return encodeFrameIdSegments(resolveFrameLinkTarget(entry.id, entry.params).segments);
}
