import { execFileSync } from 'node:child_process';
import { DISTRIBUTION_SNAPSHOT } from './distribution_snapshot.mts';
import { git, gitLine, resolveCommit, rootDir } from './git_state.mts';

/**
 * Working-tree state for the pre-push gate: reading `git status` and committing
 * what the checks rewrote.
 */
export const DEFAULT_PRE_PUSH_BASE = 'origin/main';

/** Resolve the Git base used for Vitest's affected-test selection. */
export function prePushBase(env: NodeJS.ProcessEnv): string {
  return env.NOEMATA_PRE_PUSH_BASE?.trim() || DEFAULT_PRE_PUSH_BASE;
}

/**
 * Returns the commit named by `base`, or `undefined` if Git cannot resolve it.
 * The pre-push gate rejects an unresolved base before running tests. A direct
 * `pnpm test:run --changed` selects every test when Git cannot list changed
 * files. Common causes include a missing `origin/main`, a shallow fetch, or a
 * typo in `NOEMATA_PRE_PUSH_BASE`.
 */
export function resolvePrePushBase(base: string): string | undefined {
  return resolveCommit(base);
}

/** The commit the gate writes for files its own checks rewrote. */
const FIXUP_MESSAGE =
  'chore: commit pre-push check fixups\n\n' +
  'Files rewritten by lint, Prettier, schema generation, or the build size\n' +
  'snapshot.\n';

/** One `git status --porcelain -z` entry. */
export type StatusEntry = {
  /** The two-column status code, e.g. `' M'`, `'??'`, `'R '`. */
  code: string;
  /** Paths the entry touches — a rename/copy carries its source as a second path. */
  paths: string[];
};

/**
 * Parses NUL-separated porcelain v1 output. A rename or copy puts its source
 * path in a second field. The `-z` format preserves spaces and quotes in paths.
 */
export function parseStatusEntries(stdout: string): StatusEntry[] {
  const fields = stdout.split('\0');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    if (field === undefined || field.length === 0) {
      continue;
    }
    const code = field.slice(0, 2);
    const paths = [field.slice(3)];
    if (code[0] === 'R' || code[0] === 'C') {
      index += 1;
      const source = fields[index];
      if (source !== undefined && source.length > 0) {
        paths.push(source);
      }
    }
    entries.push({ code, paths });
  }
  return entries;
}

/** Renders entries as an indented `git status --short` block, for reporting. */
export function formatStatusEntries(entries: StatusEntry[]): string {
  return entries
    .map(({ code, paths: [destination, source] }) =>
      source === undefined ? `  ${code} ${destination}` : `  ${code} ${source} -> ${destination}`,
    )
    .join('\n');
}

/**
 * Returns true when Git starts the gate with repository context. Git exports
 * `GIT_PREFIX` to hooks, shell aliases, and `rebase --exec` commands. The value
 * is empty at the work tree root. A hand run inside an alias or `rebase --exec`
 * command also returns true. `GIT_DIR` is unset for hooks in the main checkout.
 * A worktree may use a hook script from another checkout through
 * `core.hooksPath`.
 */
export function isHookInvocation(env: NodeJS.ProcessEnv): boolean {
  return env.GIT_PREFIX !== undefined;
}

/**
 * Returns whether a pass runs over the fixup commit: true when the fixups,
 * given as repository-relative paths, hold a file other than the distribution
 * snapshot. The build step measured the bundle and wrote that snapshot.
 */
export function fixupsNeedRerun(paths: readonly string[]): boolean {
  return paths.some((path) => path !== DISTRIBUTION_SNAPSHOT);
}

/** Repository-relative paths that differ between `commit` and `HEAD`. */
export function pathsChangedSince(commit: string): string[] {
  return (git(['diff', '--name-only', '--no-renames', '-z', commit, 'HEAD']) ?? '')
    .split('\0')
    .filter((path) => path.length > 0);
}

/** Changed paths — staged, unstaged, or untracked. Empty when git can't be queried. */
export function statusEntries(): StatusEntry[] {
  return parseStatusEntries(git(['status', '--porcelain', '-z']) ?? '');
}

export function headSha(): string | undefined {
  return gitLine(['rev-parse', 'HEAD']);
}

/** The checked-out branch, or undefined on a detached HEAD. */
export function currentBranch(): string | undefined {
  return gitLine(['symbolic-ref', '--quiet', '--short', 'HEAD']);
}

function runGitOrThrow(args: string[]): void {
  try {
    execFileSync('git', args, { cwd: rootDir, stdio: 'pipe' });
  } catch (error) {
    // execFileSync attaches the captured stderr to the thrown error; it says far
    // more than the "Command failed" message does.
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new Error(`git ${args[0]} failed: ${stderr || String(error)}`, { cause: error });
  }
}

/**
 * Stages exactly the reported paths and commits them, or adds them to `HEAD`
 * with `amend`. Returns the new sha.
 */
export function commitFixups(entries: StatusEntry[], { amend }: { amend: boolean }): string {
  runGitOrThrow(['add', '--', ...new Set(entries.flatMap((entry) => entry.paths))]);
  runGitOrThrow(
    amend ? ['commit', '--amend', '--no-edit'] : ['commit', '--message', FIXUP_MESSAGE],
  );
  const sha = headSha();
  if (sha === undefined) {
    throw new Error('committed the check fixups, but HEAD is no longer readable');
  }
  return sha;
}
