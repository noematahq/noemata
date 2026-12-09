import * as clack from '@clack/prompts';
import { createTwoFilesPatch } from 'diff';
import pc from 'picocolors';
import type { DraftPathResolution, DraftUpdatePath } from '@noemata/cwd/deployment/draft_update';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import { textContents, type FileContents } from '@noemata/cwd/file_system';

type Choice = 'ours' | 'theirs' | 'diff' | 'skip';

/**
 * Asks for each path whether to keep the checkout's version or take the
 * deployment's version, and shows the difference when the user asks for it.
 * A path the user skips is not in the result. Returns `null` when the user
 * cancels.
 */
export async function promptResolutions(options: {
  conflicts: readonly DraftUpdatePath[];
  draft: DraftFileLayer;
  history: DeploymentHistory;
  signal: AbortSignal;
}): Promise<DraftPathResolution[] | null> {
  const resolutions: DraftPathResolution[] = [];
  for (const conflict of options.conflicts) {
    let choice: Choice | symbol;
    do {
      choice = await clack.select<Choice>({
        message: conflict.path,
        options: [
          { value: 'ours', label: 'Keep mine', hint: keepHint(conflict) },
          { value: 'theirs', label: "Take the deployment's", hint: takeHint(conflict) },
          { value: 'diff', label: 'Show the difference' },
          { value: 'skip', label: 'Decide later' },
        ],
      });
      if (clack.isCancel(choice)) {
        return null;
      }
      if (choice === 'diff') {
        process.stdout.write(`${await difference(conflict, options)}\n`);
      }
    } while (choice === 'diff');
    if (choice !== 'skip') {
      resolutions.push({ path: conflict.path, take: choice, expected: conflict.draft });
    }
  }
  return resolutions;
}

/**
 * Returns the hint of the option that keeps the checkout's version. The hint
 * says what the option does.
 */
export function keepHint({ draft }: DraftUpdatePath): string {
  return draft === null ? 'your deletion is published' : 'your version is published';
}

/**
 * Returns the hint of the option that takes the deployment's version. The hint
 * says what the option does to the checkout's file.
 */
export function takeHint({ draft, revision }: DraftUpdatePath): string {
  if (revision === null) {
    return 'deletes your copy';
  }
  return draft === null ? "restores the deployment's version" : 'overwrites your version';
}

/**
 * Returns a unified diff from the deployment's version to the checkout's
 * version, colored for a terminal.
 */
async function difference(
  conflict: DraftUpdatePath,
  options: { draft: DraftFileLayer; history: DeploymentHistory; signal: AbortSignal },
): Promise<string> {
  const { path } = conflict;
  const [mine, theirs] = await Promise.all([
    readSide(conflict.draft, (hash) => options.draft.read([{ path, hash }], options.signal)),
    readSide(conflict.revision, (hash) => options.history.read([{ path, hash }], options.signal)),
  ]);
  if (mine === undefined || theirs === undefined) {
    return pc.dim('Binary files differ.');
  }
  return createTwoFilesPatch(path, path, theirs, mine, 'deployment', 'mine')
    .split('\n')
    .slice(2)
    .map((line) =>
      line.startsWith('+') ? pc.green(line) : line.startsWith('-') ? pc.red(line) : line,
    )
    .join('\n');
}

/**
 * Returns the text of one side's file, `''` when the side has no file, or
 * `undefined` for a binary file.
 */
async function readSide(
  hash: string | null,
  read: (
    hash: string,
  ) => Promise<readonly ({ file: { contents: FileContents } } | { error: Error })[]>,
): Promise<string | undefined> {
  if (hash === null) {
    return '';
  }
  const [result] = await read(hash);
  if (result === undefined || 'error' in result) {
    throw result?.error ?? new Error('The file could not be read.');
  }
  return 'string' in result.file.contents ? textContents(result.file.contents) : undefined;
}
