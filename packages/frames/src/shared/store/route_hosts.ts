import { pathToRouteLocation } from '@noemata/frames-store/get_frame_paths.ts';
import { isFrameFile } from './frame_file_patterns.ts';
import { resolveFrameLinkTarget } from './link_target.ts';
import {
  buildRouteTrie,
  matchHost,
  matchHostChain,
  type RouteChainEntry,
  type RouteTrie,
} from './route_trie.ts';

/** Builds a route trie from listed paths that match the frame store's file patterns. */
export function routeTrieOf(paths: Iterable<string>): RouteTrie {
  const framePaths = [...paths].filter(isFrameFile);
  return buildRouteTrie({ entries: new Map(framePaths.map((path) => [path, null])) });
}

/** Returns the deepest frame in `trie` hosting the file at `path`, or `null` when no frame hosts it. */
export function fileFrameIn(trie: RouteTrie, path: string): RouteChainEntry | null {
  return fileFramesIn(trie, path).at(-1) ?? null;
}

/**
 * Returns the frames in `trie` hosting the file at `path`, outermost first and
 * the deepest host last, or an empty list when no frame hosts it. `path` is
 * inside `@frames/`.
 */
export function fileFramesIn(trie: RouteTrie, path: string): RouteChainEntry[] {
  const { id, file } = pathToRouteLocation(path);
  return matchHostChain(trie, routeSegmentsOf(id), file ? 'file' : 'route');
}

/** Returns the deepest frame in `trie` hosting `routeId`, or `null` when no frame applies. */
export function routeHostIn(trie: RouteTrie, routeId: string): RouteChainEntry | null {
  return matchHost(trie, routeSegmentsOf(routeId), 'route');
}

function routeSegmentsOf(routeId: string) {
  return routeId === '' ? [] : resolveFrameLinkTarget(routeId).segments;
}
