import { createPathMatcher } from '../file_system/path_pattern.ts';

/**
 * `.shared` path segments identify deployment-scoped, unversioned data.
 * `*.shared.*` matches names such as `oncall.shared.md`; `*.shared` matches
 * names such as `chat.shared`. A matching directory applies to its subtree.
 * Draft layers reject these paths; declared file-store areas handle their
 * writes.
 */
export const SHARED_SEGMENT_PATTERNS = ['*.shared.*', '*.shared'];

/**
 * {@link SHARED_SEGMENT_PATTERNS} expanded for the file store's full-path
 * matcher, whose globs are segment-bounded: each segment pattern matches as a
 * trailing file name and as any ancestor directory, whose subtree is then
 * shared.
 */
export const SHARED_FILE_PATTERNS = SHARED_SEGMENT_PATTERNS.flatMap((segment) => [
  `**/${segment}`,
  `**/${segment}/**`,
]);

const matchSharedPath = createPathMatcher({ patterns: SHARED_FILE_PATTERNS });

/** Whether `path` is deployment-scoped unversioned data per {@link SHARED_FILE_PATTERNS}. */
export function isSharedPath(path: string): boolean {
  return matchSharedPath(path);
}
