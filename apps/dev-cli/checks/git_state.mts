import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Git state shared by the check scripts, plus the gate markers they keep under
 * the git dir — untracked files naming the commit a gate was satisfied for, so
 * scoped to one worktree.
 *
 * Everything here fails open: git or the filesystem refusing to answer yields
 * `undefined` rather than throwing, because the worst outcome is a gate that
 * re-runs or re-prompts. Kept to node builtins and free of import-time side
 * effects so the callers can be unit tested without dragging in a check
 * pipeline (or its logger).
 */
export const rootDir = path.resolve(import.meta.dirname, '../../..');

/** Raw stdout of a git command, or undefined when it can't be run. */
export function git(args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' });
  } catch {
    return undefined;
  }
}

/** As {@link git}, for commands whose output is a single line. */
export function gitLine(args: string[]): string | undefined {
  return git(args)?.trim() || undefined;
}

/**
 * Whether a git command exits zero, for predicates that answer through the exit
 * code rather than stdout (`merge-base --is-ancestor`). A command that cannot be
 * run at all reports false, in keeping with the fail-open note above.
 */
export function gitSucceeds(args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd: rootDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let resolvedGitDir: string | null | undefined;

/** The absolute git dir — this worktree's, not the main checkout's. */
function gitDir(): string | undefined {
  if (resolvedGitDir === undefined) {
    const dir = gitLine(['rev-parse', '--git-dir']);
    resolvedGitDir =
      dir === undefined ? null : path.isAbsolute(dir) ? dir : path.join(rootDir, dir);
  }
  return resolvedGitDir ?? undefined;
}

let resolvedCommonDir: string | null | undefined;

/** The absolute git common dir, which every worktree of the repository shares. */
export function gitCommonDir(): string | undefined {
  if (resolvedCommonDir === undefined) {
    resolvedCommonDir =
      gitLine(['rev-parse', '--path-format=absolute', '--git-common-dir']) ?? null;
  }
  return resolvedCommonDir ?? undefined;
}

export function readGateMarker(name: string): string | undefined {
  const dir = gitDir();
  if (dir === undefined) {
    return undefined;
  }
  try {
    return readFileSync(path.join(dir, name), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

export function writeGateMarker(name: string, content: string): void {
  const dir = gitDir();
  if (dir === undefined) {
    return;
  }
  try {
    writeFileSync(path.join(dir, name), `${content}\n`);
  } catch {
    // See the fail-open note above.
  }
}

/** The commit `ref` names, or `undefined` when git cannot resolve it. */
export function resolveCommit(ref: string): string | undefined {
  return gitLine(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
}

/** Shas are shown at a uniform width across every check script's output. */
export function short(sha: string): string {
  return sha.slice(0, 12);
}
