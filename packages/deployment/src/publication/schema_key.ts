import path from 'node:path';
import { applyEdits, findNodeAtLocation, modify, type ParseError, parseTree } from 'jsonc-parser';
import { type File, withHash } from '@noemata/cwd/file_system';
import { schemaFileFor } from '@noemata/frames-store/file_kinds.ts';

/** The directory of the generated JSON Schemas, relative to the project root. */
const SCHEMAS_DIR = '.data/schemas';

const LEADING_SCHEMA_KEY = /^\s*\{\s*"\$schema"\s*:/;

/**
 * The `$schema` reference of the file at workspace path `filePath`: the path of
 * its kind's schema in `.data/schemas/`, relative to the file's directory.
 * Returns `null` when `filePath` is not a base or overlay file of a kind that
 * takes a `$schema` key.
 */
export function schemaKeyRef(filePath: string): string | null {
  const schemaFile = schemaFileFor(filePath);
  if (schemaFile === null) {
    return null;
  }
  const ref = path.posix.relative(
    path.posix.dirname(filePath),
    path.posix.join(SCHEMAS_DIR, schemaFile),
  );
  // Editors resolve `$schema` relative to the file, so a downward path such as
  // `.data/schemas/…` gets a `./` prefix.
  return ref.startsWith('..') ? ref : `./${ref}`;
}

/**
 * Returns `text` with `"$schema": ref` inserted as the first property of its
 * root object, indented like the existing properties. Returns `null` when the
 * text does not parse as JSONC, or its root is not an object or already has
 * `$schema`.
 */
export function withSchemaKey(text: string, ref: string): string | null {
  // Avoids parsing files whose first property is `$schema`.
  if (LEADING_SCHEMA_KEY.test(text)) {
    return null;
  }
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || root?.type !== 'object') {
    return null;
  }
  if (findNodeAtLocation(root, ['$schema']) !== undefined) {
    return null;
  }
  // jsonc-parser takes the line ending from the text, but not the indentation.
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const edits = modify(text, ['$schema'], ref, {
    formattingOptions: { insertSpaces: indent[0] !== '\t', tabSize: indent.length },
    getInsertionIndex: () => 0,
  });
  return applyEdits(text, edits);
}

/**
 * Returns `file` with the `$schema` key of {@link schemaKeyRef} added, or
 * `null` when its kind takes no `$schema` key, it does not parse, its root is
 * not an object, or it has a `$schema` key.
 */
export function addSchemaKey(file: File): File | null {
  const ref = schemaKeyRef(file.path);
  if (ref === null || !('string' in file.contents)) {
    return null;
  }
  const text = withSchemaKey(file.contents.string, ref);
  return text === null ? null : withHash({ path: file.path, contents: { string: text } });
}
