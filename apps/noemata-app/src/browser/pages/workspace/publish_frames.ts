import { FRAMES_DIR } from '@noemata/frames-store/get_frame_paths.ts';
import type { RouteChainEntry } from '@noemata/frames/shared/store/route_trie.ts';
import type { PublishFrame, PublishFramesOf } from './publish_tree_nodes.ts';

/** Returns the frames hosting a path inside `@frames/` in one revision, outermost first. */
export type HostFramesOf = (path: string) => readonly RouteChainEntry[];

/**
 * The state of the publish tree's frame lookup:
 *
 * - `loading`: the served revision is being listed.
 * - `ready`: every path can be placed under its frames.
 * - `failed`: the served revision could not be listed. `framesOf` places
 *   deleted paths at the root of the tree, and `message` is the reason.
 */
export type PublishFrameLookup =
  | { loading: Record<string, never> }
  | { ready: { framesOf: PublishFramesOf } }
  | { failed: { framesOf: PublishFramesOf; message: string } };

/**
 * Returns the frame lookup of the publish page's tree. A path the draft keeps
 * is looked up in `draft`, and a path the draft deletes in `served`. No frame
 * hosts a path outside `@frames/`.
 */
export function publishFramesOf(draft: HostFramesOf, served: HostFramesOf): PublishFramesOf {
  return (path, deleted) => {
    if (!path.startsWith(`${FRAMES_DIR}/`)) {
      return [];
    }
    return (deleted ? served : draft)(path).map(frameOf);
  };
}

/** Places no path under a frame. */
export const NO_FRAMES: HostFramesOf = () => [];

function frameOf(entry: RouteChainEntry): PublishFrame {
  return {
    route: entry.routeId,
    folder: entry.framePath.slice(0, entry.framePath.lastIndexOf('/')),
  };
}
