import { lstatSync } from 'node:fs';
import path from 'node:path';
import { git, rootDir } from './git_state.mts';

/**
 * Returns the paths a Prettier run over every file passes in place of `.`, or
 * `['.']` when Git cannot list the files. Paths are relative to the repository
 * root.
 *
 * Prettier's experimental CLI reads every file under a directory it walks
 * before it applies `.gitignore` and `.prettierignore`, which costs about 3 KB
 * of memory per ignored file. A main checkout with hundreds of worktrees under
 * `.claude/worktrees` runs it out of heap.
 */
export function prettierFullRunTargets(): string[] {
  const listed = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const ignored = git([
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
  ]);
  if (listed === undefined || ignored === undefined) {
    return ['.'];
  }
  return coverListedFiles({
    files: splitNul(listed),
    ignoredDirectories: splitNul(ignored).filter((entry) => entry.endsWith('/')),
    isWalked: (entry) =>
      lstatSync(path.join(rootDir, entry), { throwIfNoEntry: false })?.isSymbolicLink() === false,
  });
}

/**
 * Returns the fewest paths that hold every one of `files` and no directory of
 * `ignoredDirectories`. A directory is listed whole unless an ignored directory
 * sits below it; then its entries that hold listed files are covered one by
 * one.
 *
 * @param files Tracked and untracked files that Git does not ignore.
 * @param ignoredDirectories Ignored directories, each ending in `/`, as
 *   `git ls-files --ignored --directory` reports them.
 * @param isWalked Whether a path is on disk and not a symbolic link. This
 *   leaves out tracked files deleted from the working tree, and links, which
 *   Prettier follows when they are passed and skips when it walks a directory.
 */
export function coverListedFiles({
  files,
  ignoredDirectories,
  isWalked,
}: {
  files: readonly string[];
  ignoredDirectories: readonly string[];
  isWalked: (entry: string) => boolean;
}): string[] {
  const targets: string[] = [];
  const visit = (prefix: string, paths: readonly string[]): void => {
    const children = new Map<string, string[]>();
    for (const file of paths) {
      const slash = file.indexOf('/', prefix.length);
      const entry = slash === -1 ? file : file.slice(0, slash);
      const group = children.get(entry);
      if (group === undefined) {
        children.set(entry, [file]);
      } else {
        group.push(file);
      }
    }
    for (const [entry, group] of children) {
      const directory = `${entry}/`;
      const isFile = group.length === 1 && group[0] === entry;
      if (!isFile && ignoredDirectories.some((ignored) => ignored.startsWith(directory))) {
        visit(directory, group);
      } else if (isWalked(entry)) {
        targets.push(entry);
      }
    }
  };
  visit('', files);
  return targets;
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry !== '');
}
