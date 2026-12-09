import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { RouteMatch } from './route_trie.ts';

/**
 * Returns whether a local file serves the route as its page, rendered file, or
 * a frame in its chain.
 */
export function isLocalRoute(match: RouteMatch): boolean {
  return [match.pagePath, match.filePath, ...match.chain.map((entry) => entry.framePath)].some(
    (path) => path !== undefined && isLocalPath(path),
  );
}
