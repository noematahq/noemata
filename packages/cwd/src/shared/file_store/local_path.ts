import { createPathMatcher } from '../file_system/path_pattern.ts';

/**
 * Matches directories named `.local` or ending in `.local`. Files below those
 * directories are excluded from Git and publication. File names do not affect
 * locality.
 */
const LOCAL_DIRECTORY_PATTERN = '*.local';

/** Git ignore pattern for local directories. The trailing slash limits it to directories. */
export const LOCAL_GITIGNORE_PATTERN = `${LOCAL_DIRECTORY_PATTERN}/`;

/**
 * Full-path glob for files below a local directory, at any depth.
 */
export const LOCAL_FILE_PATTERNS = [`**/${LOCAL_DIRECTORY_PATTERN}/**`];

const matchLocalPath = createPathMatcher({ patterns: LOCAL_FILE_PATTERNS });

/**
 * Returns whether `path` is inside a local directory. Pass a file path, not a
 * directory path or route.
 */
export function isLocalPath(path: string): boolean {
  return matchLocalPath(path);
}
