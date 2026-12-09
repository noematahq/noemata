import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parseTree,
  type FormattingOptions,
  type Node,
  type ParseError,
} from 'jsonc-parser';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import {
  FileDeletedError,
  FileNotFoundError,
  StaleContentError,
  textContents,
  withHash,
  type Condition,
  type File,
  type FileEntry,
} from '@noemata/cwd/file_system';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';

/** Two-space indentation with LF newlines, as the pack installer writes files. */
const FORMATTING: FormattingOptions = { insertSpaces: true, tabSize: 2, eol: '\n' };

/** The text to write and the condition that guards the write. */
export interface Edit {
  text: string;
  condition: Condition;
}

/** Creates a status 409 error for a file that changed after indexing. */
function changedError(path: string, cause: Error): CommandFailedError {
  return new CommandFailedError(`"${path}" changed while the command ran. Run the command again.`, {
    statusCode: 409,
    cause,
  });
}

/**
 * Parses `file` as the runtime does, accepting comments and trailing commas.
 * Fails the command when the file has any other syntax error.
 */
function parseEntryFile(file: File): Node {
  const errors: ParseError[] = [];
  const tree = parseTree(textContents(file.contents), errors, {
    disallowComments: false,
    allowTrailingComma: true,
  });
  if (tree === undefined || errors.length > 0) {
    throw new CommandFailedError(
      `"${file.path}" is not valid JSON. Fix the file and run the command again.`,
    );
  }
  return tree;
}

/** Returns the value at `path` in `file`, or `undefined` when the file has none. */
export function entryFileValue(file: File, path: (string | number)[]): unknown {
  return findNodeAtLocation(parseEntryFile(file), path)?.value;
}

/** Returns whether `file` defines `name` under `key`, optionally checking for `field`. */
export function definesEntry(file: File, key: string, name: string, field?: string): boolean {
  const entry = findNodeAtLocation(parseEntryFile(file), [key, name]);
  if (entry === undefined) {
    return false;
  }
  return (
    field === undefined ||
    (entry.type === 'object' && findNodeAtLocation(entry, [field]) !== undefined)
  );
}

/** Sets the value at `path` in `current` and guards the write with its current hash. */
export function editInPlace(current: File, path: (string | number)[], value: unknown): Edit {
  const text = textContents(current.contents);
  const edited = applyEdits(text, modify(text, path, value, { formattingOptions: FORMATTING }));
  return { text: edited, condition: { ifMatch: current.hash } };
}

/** Creates a file from `seed` with the value at `path`, if the file does not exist. */
export function newFile(seed: object, path: (string | number)[], value: unknown): Edit {
  const text = JSON.stringify(seed, null, 2);
  return {
    text: `${applyEdits(text, modify(text, path, value, { formattingOptions: FORMATTING }))}\n`,
    condition: { ifAbsent: {} },
  };
}

/**
 * Reads `path` at the hash recorded in the tree. Returns `null` when the tree
 * has no entry; throws with status 409 when the file changed after indexing.
 */
export async function readIndexed(
  directory: LayeredWorkingDirectory,
  path: string,
  indexed: FileEntry | undefined,
  signal: AbortSignal,
): Promise<File | null> {
  if (indexed === undefined) {
    return null;
  }
  const [read] = await directory.contents.readEach([{ path, hash: indexed.hash }], signal);
  if (read === undefined) {
    return null;
  }
  if ('file' in read) {
    return read.file;
  }
  if (FileNotFoundError.is(read.error) || FileDeletedError.is(read.error)) {
    throw changedError(path, read.error);
  }
  throw read.error;
}

/** Writes `edit` to `path`; a stale condition becomes a 409 `CommandFailedError`. */
export async function writeEdit(
  directory: LayeredWorkingDirectory,
  path: string,
  edit: Edit,
  signal: AbortSignal,
): Promise<void> {
  const [outcome] = await directory.mutate(
    [
      {
        write: {
          ...withHash({ path, contents: { string: edit.text } }),
          condition: edit.condition,
        },
      },
    ],
    signal,
  );
  if (outcome !== undefined && 'error' in outcome) {
    if (StaleContentError.is(outcome.error)) {
      throw changedError(path, outcome.error);
    }
    throw outcome.error;
  }
}
