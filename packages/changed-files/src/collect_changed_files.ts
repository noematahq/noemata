import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ChangedFilesError } from './changed_files_errors.ts';

/**
 * Selects the comparison base. `mergeBaseWith` compares from the merge base of
 * the ref and `head`; `commit` compares the trees at the two commits.
 */
export type ChangedFilesBase = { mergeBaseWith: string } | { commit: string };

export interface ChangedFilesOptions {
  /** Absolute path of the root of the Git work tree. */
  rootDir: string;
  base: ChangedFilesBase;
  /**
   * The Git ref whose commits to list. `null` lists the commits of `HEAD` plus
   * the staged, unstaged, and untracked files of the work tree.
   */
  head: string | null;
}

/**
 * Lists NUL-separated paths. `-z` prints paths unquoted; without it Git quotes
 * a path that holds a tab, a quote, or a non-ASCII character.
 *
 * The `GIT_*` variables are removed: a Git hook such as `pre-push` exports
 * `GIT_DIR`, which takes precedence over the working directory.
 */
function listPaths(rootDir: string, command: readonly string[]): string[] {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  let listing: string;
  try {
    listing = execFileSync('git', [...command, '-z'], {
      cwd: rootDir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (cause) {
    throw new ChangedFilesError(command, { cause });
  }
  return listing.split('\0').filter((file) => file.length > 0);
}

/**
 * Returns the absolute paths of the files that differ between `head` and
 * `base`. A rename lists both the old and the new path, and a deleted file is
 * listed.
 *
 * @throws {ChangedFilesError} when Git cannot list the files, for example
 * because `base` names no commit.
 */
export function collectChangedFiles({ rootDir, base, head }: ChangedFilesOptions): string[] {
  // `--no-renames` reports a rename as a deletion and an addition.
  const diff = ['diff', '--name-only', '--no-renames'];
  const range = (to: string) =>
    'mergeBaseWith' in base ? `${base.mergeBaseWith}...${to}` : `${base.commit}..${to}`;
  const files =
    head === null
      ? [
          ...listPaths(rootDir, [...diff, range('HEAD')]),
          ...listPaths(rootDir, [...diff, '--cached']),
          ...listPaths(rootDir, ['ls-files', '--other', '--modified', '--exclude-standard']),
        ]
      : listPaths(rootDir, [...diff, range(head)]);
  return [...new Set(files)].map((file) => path.join(rootDir, file));
}
