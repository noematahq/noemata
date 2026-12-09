import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import {
  getManagedAgentWorktreeRoots,
  getWorktreeNameForPath,
  listWorktrees,
  managedWorktreeForPath,
  type ManagedAgentWorktreeRoot,
  type WorktreeEntry,
} from '@noemata/workspace/worktree.ts';

const execFileAsync = promisify(execFile);

/**
 * A linked worktree with the repository-unique name Git assigned it.
 */
export interface NamedWorktreeEntry extends WorktreeEntry {
  name: string;
}

/** Filter and name worktree entries. Exposed separately for deterministic tests. */
export function pickableWorktreeEntries(
  entries: WorktreeEntry[],
  currentName: string | null,
  resolveName: (path: string) => string | null,
  roots: ManagedAgentWorktreeRoot[],
): NamedWorktreeEntry[] {
  return entries.flatMap((entry) => {
    if (entry.bare || entry.locked || managedWorktreeForPath(entry.path, roots) !== entry.path) {
      return [];
    }
    const name = resolveName(entry.path);
    return name === null || name === currentName ? [] : [{ ...entry, name }];
  });
}

/**
 * Every agent-managed linked worktree a picker should offer. Excludes manual
 * worktrees, the main entry, current worktree, and locked worktrees.
 */
export function pickableWorktrees(currentName: string | null): NamedWorktreeEntry[] {
  return pickableWorktreeEntries(
    listWorktrees(),
    currentName,
    getWorktreeNameForPath,
    getManagedAgentWorktreeRoots(),
  );
}

/** Resolve an exact Git worktree name or an unambiguous checkout basename. */
export function resolveNamedWorktreeEntry(
  value: string,
  entries: WorktreeEntry[],
  resolveName: (path: string) => string | null,
): NamedWorktreeEntry | null {
  const named = entries.flatMap((entry) => {
    const name = resolveName(entry.path);
    return name === null ? [] : [{ ...entry, name }];
  });
  const exact = named.find((entry) => entry.name === value);
  if (exact !== undefined) {
    return exact;
  }
  const aliases = named.filter((entry) => basename(entry.path) === value);
  return aliases.length === 1 ? aliases[0] : null;
}

/**
 * Whether a worktree's branch still has work that is not in `main`.
 *
 *   - `merged`: every commit on the branch is already in `main` — either a
 *     plain merge/fast-forward, or a squash merge (detected below).
 *   - `unmerged`: the branch carries commits whose changes are not in `main`.
 *   - `unknown`: a git command failed (e.g. the branch ref is gone).
 */
export interface BranchMergeStatus {
  state: 'merged' | 'unmerged' | 'unknown';
  /** Commits on the branch but not in `main` by topology (`rev-list` count). */
  ahead: number;
}

/** Runs a read-only git command, returning trimmed stdout or `null` on failure. */
export type GitRunner = (args: string[]) => Promise<string | null>;

/**
 * Default git runner. Tolerant — any failure (missing ref, not a repo) yields
 * `null`, mirroring the `lsof` handling in the process-cleanup module.
 */
const defaultGitRunner: GitRunner = async (args) => {
  try {
    const { stdout } = await execFileAsync('git', args, { encoding: 'utf8' });
    return stdout.trim();
  } catch {
    return null;
  }
};

/**
 * Classify a branch against `mainRef`, accounting for squash merges.
 *
 * A plain merge leaves the branch's commits reachable from `main`, so the
 * `rev-list` ahead count is `0`. A squash merge does not: the branch's commits
 * never enter `main`'s history, only a single new commit with the same tree.
 * To catch that, synthesize the branch's cumulative change as one commit on top
 * of the merge base and ask `git cherry` whether `main` already contains an
 * equivalent patch (leading `-` = present, `+` = absent). `commit-tree` writes
 * only a dangling, GC-able object — it touches no ref or working tree.
 */
export async function branchMergeStatus(
  mainRef: string,
  branch: string,
  run: GitRunner = defaultGitRunner,
): Promise<BranchMergeStatus> {
  const aheadRaw = await run(['rev-list', '--count', `${mainRef}..${branch}`]);
  if (aheadRaw === null) {
    return { state: 'unknown', ahead: 0 };
  }
  const ahead = Number(aheadRaw);
  if (!Number.isInteger(ahead)) {
    return { state: 'unknown', ahead: 0 };
  }
  if (ahead === 0) {
    return { state: 'merged', ahead: 0 };
  }

  const [mergeBase, tree] = await Promise.all([
    run(['merge-base', mainRef, branch]),
    run(['rev-parse', `${branch}^{tree}`]),
  ]);
  if (mergeBase === null || tree === null) {
    return { state: 'unknown', ahead };
  }
  const dangling = await run(['commit-tree', tree, '-p', mergeBase, '-m', 'squash-probe']);
  if (dangling === null) {
    return { state: 'unknown', ahead };
  }
  const cherry = await run(['cherry', mainRef, dangling]);
  if (cherry === null) {
    return { state: 'unknown', ahead };
  }
  return { state: cherry.startsWith('-') ? 'merged' : 'unmerged', ahead };
}

/**
 * Whether the worktree at `worktreePath` has uncommitted changes. `false` when
 * the status check fails (treated as clean rather than blocking cleanup). Must
 * be given the absolute worktree path.
 */
export async function isDirty(
  worktreePath: string,
  run: GitRunner = defaultGitRunner,
): Promise<boolean> {
  const output = await run(['-C', worktreePath, 'status', '--porcelain']);
  return output !== null && output.length > 0;
}

/** Raised when a git mutation (`worktree remove`) fails. */
export class WorktreeGitError extends Error {
  readonly operation: string;
  readonly detail: string;
  constructor(operation: string, detail: string) {
    super(`git ${operation} failed: ${detail}`);
    this.operation = operation;
    this.detail = detail;
    this.name = 'WorktreeGitError';
  }

  static is(error: unknown): error is WorktreeGitError {
    return error instanceof WorktreeGitError;
  }
}

/**
 * Remove a linked worktree. Uses `--force` because the caller has already
 * confirmed the removal (the picker leaves dirty/unmerged worktrees unchecked),
 * and a plain `worktree remove` refuses a dirty tree. Throws
 * {@link WorktreeGitError} on failure.
 */
export async function removeWorktree(
  worktreePath: string,
  run: GitRunner = defaultGitRunner,
): Promise<void> {
  // `--force` twice also removes a worktree whose admin files are missing.
  const result = await run(['worktree', 'remove', '--force', '--force', worktreePath]);
  if (result === null) {
    throw new WorktreeGitError('worktree remove', worktreePath);
  }
}
