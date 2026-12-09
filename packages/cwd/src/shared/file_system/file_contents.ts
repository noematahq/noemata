import { BinaryContentsError, FileContentsKindError } from './file_errors.ts';

/** Text or raw bytes; {@link contentKindForPath} selects the variant from the file extension. */
export type FileContents = { string: string } | { binary: Uint8Array };

/** File extensions whose contents are raw bytes. Other files use UTF-8 text. */
const BINARY_FILE_EXTENSIONS: readonly string[] = ['arrow', 'bin'];

type FileContentKind = 'text' | 'binary';

/** The contents variant `path` carries, decided by its extension. */
export function contentKindForPath(path: string): FileContentKind {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
  return BINARY_FILE_EXTENSIONS.includes(extension) ? 'binary' : 'text';
}

/** Throws `FileContentsKindError` when the contents variant does not match the path extension. */
export function assertContentsKind(path: string, contents: FileContents): void {
  const expected = contentKindForPath(path);
  const actual = 'string' in contents ? 'text' : 'binary';
  if (expected !== actual) {
    throw new FileContentsKindError(path, expected);
  }
}

/**
 * The text of `contents`; throws {@link BinaryContentsError} for binary — for
 * readers whose paths are text by construction (frame files, notebooks).
 */
export function textContents(contents: FileContents): string {
  if ('string' in contents) {
    return contents.string;
  }
  throw new BinaryContentsError();
}
