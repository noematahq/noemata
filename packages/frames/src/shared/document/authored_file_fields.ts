import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { resolveAuthoredPath } from '@noemata/frames-store/resolve_workspace_path.ts';

/** Returns the `file` field of an object input, or `null` for any other input. */
function objectFile(input: unknown): string | null {
  return isPlainObject(input) && typeof input.file === 'string' ? input.file : null;
}

/** Returns a table-factory input's file path, given as a string or a `file` field. */
function tableFactoryFile(input: unknown): string | null {
  return typeof input === 'string' ? input : objectFile(input);
}

/**
 * Authored keys whose input names a workspace file, each with the function
 * that reads the file path from the input, or returns `null` when the input
 * names no literal path.
 */
export const AUTHORED_FILE_FIELDS: Readonly<Record<string, (input: unknown) => string | null>> = {
  '@expr/from_arrow': tableFactoryFile,
  '@expr/from_csv': tableFactoryFile,
  '@expr/from_json': tableFactoryFile,
  '@block/md': objectFile,
};

/**
 * Resolves the file path that the input of an {@link AUTHORED_FILE_FIELDS}
 * key names against its document. Inputs without a literal path and paths
 * that leave the workspace stay unchanged, so reading the file reports the
 * path as authored.
 */
export function resolveAuthoredFileField(
  fileOf: (input: unknown) => string | null,
  input: unknown,
  documentPath: string,
): unknown {
  const file = fileOf(input);
  if (file === null) {
    return input;
  }
  const resolved = resolveAuthoredFilePath(file, documentPath);
  if (isPlainObject(input)) {
    input.file = resolved;
    return input;
  }
  return resolved;
}

/**
 * Resolves a file path authored in the document at `documentPath`. A path that
 * leaves the workspace stays unchanged, so reading the file reports the path as
 * authored.
 */
export function resolveAuthoredFilePath(file: string, documentPath: string): string {
  try {
    return resolveAuthoredPath(file, documentPath);
  } catch {
    return file;
  }
}
