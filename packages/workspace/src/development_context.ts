import { resolve } from 'node:path';
import { findMonorepoRoot } from './monorepo_root.ts';
import { getWorktreeNameForPath, getWorktreePortOffset } from './worktree.ts';

/** The source checkout used by a development entry point. */
export interface DevelopmentContext {
  rootDir: string;
  /** Git's private worktree name; null for the main checkout or a source archive. */
  worktreeName: string | null;
  /** The derived offset, including NOEMATA_WORKTREE_OFFSET when set. */
  portOffset: number;
}

/**
 * Detects development context from the entry point's source directory, independently
 * of the current working directory. Published entry points pass null.
 */
export function detectDevelopmentContext(
  sourceDirectory: string | null,
): DevelopmentContext | null {
  if (sourceDirectory === null) {
    return null;
  }
  const rootDir = findMonorepoRoot(resolve(sourceDirectory));
  if (rootDir === null) {
    return null;
  }
  const worktreeName = getWorktreeNameForPath(rootDir);
  return { rootDir, worktreeName, portOffset: getWorktreePortOffset(worktreeName) };
}
