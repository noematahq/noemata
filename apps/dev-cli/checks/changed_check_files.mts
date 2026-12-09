import { statSync } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import { changedFiles } from './affected_test_files.mts';
import { rootDir } from './git_state.mts';
import { prePushBase } from './pre_push_tree.mts';
import { readWorkspaceInputsFile } from './workspace_inputs.ts';

/** The files a per-file check covers: every file, with the reason, or the listed ones. */
export type CheckFiles = { all: { reason: string } } | { files: string[] };

/** Above this count a check runs on every file, which keeps the command line short. */
const MAX_LISTED_FILES = 400;

const BASE_ARGUMENT = '--base=';

/**
 * Returns the files that ESLint and Prettier check, and prints one line that
 * says which: the files that differ from the base, including staged, unstaged
 * and untracked files. Paths are relative to the repository root. Deleted
 * files are left out.
 *
 * The base is `--base=<ref>` when the caller passes it, and otherwise the
 * pre-push base (`origin/main`, or `NOEMATA_PRE_PUSH_BASE`).
 *
 * Both tools check one file at a time, so an unchanged file keeps the result
 * it had on the base. The result is `all` when a changed file matches
 * `lint_full_run_triggers` in `workspace_inputs.json`, which lists the files
 * that configure the tools, when `--all-files` is passed, when Git cannot list
 * the changes, and when more than {@link MAX_LISTED_FILES} files changed.
 *
 * @param verb Starts the printed line, as in `Linting 3 changed files.`
 */
export function changedCheckFiles(verb: string): CheckFiles {
  const selection = selectFromGit();
  const subject =
    'all' in selection
      ? `every file: ${selection.all.reason}`
      : `${selection.files.length} changed ${selection.files.length === 1 ? 'file' : 'files'}`;
  process.stdout.write(`${verb} ${subject}.\n`);
  return selection;
}

function selectFromGit(): CheckFiles {
  if (process.argv.includes('--all-files')) {
    return { all: { reason: '--all-files' } };
  }
  const base =
    process.argv.find((arg) => arg.startsWith(BASE_ARGUMENT))?.slice(BASE_ARGUMENT.length) ??
    prePushBase(process.env);
  const changed = changedFiles(base);
  if (changed === undefined) {
    return { all: { reason: `git cannot list the files changed since ${base}` } };
  }
  return selectCheckFiles({
    changed: changed.map((file) => path.relative(rootDir, file).split(path.sep).join('/')),
    triggers: readWorkspaceInputsFile(rootDir).lint_full_run_triggers,
    isFile: (file) =>
      statSync(path.join(rootDir, file), { throwIfNoEntry: false })?.isFile() === true,
  });
}

/**
 * Decides between every file and the changed ones. `changed` holds paths
 * relative to the repository root, and `isFile` says which of them still exist.
 */
export function selectCheckFiles({
  changed,
  triggers,
  isFile,
}: {
  changed: readonly string[];
  triggers: readonly string[];
  isFile: (file: string) => boolean;
}): CheckFiles {
  const isTrigger = picomatch([...triggers], { dot: true });
  const trigger = changed.find((file) => isTrigger(file));
  if (trigger !== undefined) {
    return { all: { reason: `${trigger} changed` } };
  }
  const files = changed.filter(isFile);
  if (files.length > MAX_LISTED_FILES) {
    return { all: { reason: `${files.length} files changed` } };
  }
  return { files };
}
