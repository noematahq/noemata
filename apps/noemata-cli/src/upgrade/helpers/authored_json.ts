import { applyEdits, findNodeAtLocation, modify, parseTree, type JSONPath } from 'jsonc-parser';
import { schemaFileFor } from '@noemata/frames-store/file_kinds.ts';
import { type File, withHash } from '@noemata/cwd/file_system';
import { UpgradeError } from '../upgrade_errors.ts';

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sets or removes an object property at its authored source path. */
export type SetAuthoredProperty = (path: [...JSONPath, string], value: unknown) => void;

/** Edits JSON text and its parsed value together so parent edits retain earlier child edits. */
export function editAuthoredJSON(
  file: File,
  visit: (root: unknown, set: SetAuthoredProperty) => void,
): File {
  if (schemaFileFor(file.path) === null || !('string' in file.contents)) {
    return file;
  }
  let root: unknown;
  try {
    root = JSON.parse(file.contents.string);
  } catch {
    // Publication validation reports malformed authored files.
    return file;
  }
  return withText(file, editJSONText(file.contents.string, root, visit, file.path));
}

/** Returns `file` with `text` as its contents, or `file` itself when the text is unchanged. */
export function withText(file: File, text: string): File {
  return 'string' in file.contents && file.contents.string === text
    ? file
    : withHash({ path: file.path, contents: { string: text } });
}

/**
 * Returns `text` with the edits `visit` makes through its `set` callback.
 * `root` is the parsed value of `text`; each edit also updates `root`.
 * `label` names the source of `text` in errors.
 */
export function editJSONText(
  text: string,
  root: unknown,
  visit: (root: unknown, set: SetAuthoredProperty) => void,
  label: string,
): string {
  let edited = text;
  const unit = indentUnit(text);
  // Object and array values follow a multi-line text's indentation. Other edits stay
  // unformatted, because a formatted insert also reformats its enclosing object.
  const tabs = unit?.startsWith('\t') ?? false;
  const formattingOptions =
    unit === null ? undefined : { insertSpaces: !tabs, tabSize: tabs ? 1 : unit.length };
  visit(root, (path, value) => {
    let parent = root;
    for (const key of path.slice(0, -1)) {
      parent = Array.isArray(parent)
        ? parent[Number(key)]
        : isObject(parent)
          ? parent[key]
          : undefined;
    }
    if (!isObject(parent)) {
      throw new UpgradeError(
        `${label}: migration edit does not name an object property: ${JSON.stringify(path)}.`,
      );
    }
    const key = path[path.length - 1]!;
    edited = applyEdits(
      edited,
      modify(edited, path, value, {
        formattingOptions:
          typeof value === 'object' && value !== null ? formattingOptions : undefined,
      }),
    );
    if (value === undefined) {
      delete parent[key];
    } else {
      parent[key] = value;
    }
  });
  return edited;
}

/**
 * Inserts `key` with `value` as the last property of the object at `path` in
 * `text`, using the file's indentation. Leaves every other character
 * unchanged. Throws an `UpgradeError` when `path` does not name an object or
 * the object already has `key`.
 */
export function insertAuthoredProperty(
  text: string,
  path: JSONPath,
  key: string,
  value: unknown,
): string {
  const root = parseTree(text);
  const node =
    root === undefined ? undefined : path.length === 0 ? root : findNodeAtLocation(root, path);
  if (node?.type !== 'object') {
    throw new UpgradeError(`migration edit does not name an object: ${JSON.stringify(path)}.`);
  }
  const properties = node.children ?? [];
  if (properties.some((property) => property.children?.[0]?.value === key)) {
    throw new UpgradeError(
      `migration edit inserts an existing property: ${JSON.stringify([...path, key])}.`,
    );
  }
  const unit = indentUnit(text) ?? '  ';
  const objectIndent = lineIndent(text, node.offset);
  const last = properties[properties.length - 1];
  const propertyIndent = last === undefined ? objectIndent + unit : lineIndent(text, last.offset);
  const serialized = JSON.stringify(value, null, unit).split('\n').join(`\n${propertyIndent}`);
  const property = `${JSON.stringify(key)}: ${serialized}`;
  if (last === undefined) {
    const open = node.offset + 1;
    const close = node.offset + node.length - 1;
    return `${text.slice(0, open)}\n${propertyIndent}${property}\n${objectIndent}${text.slice(close)}`;
  }
  const end = last.offset + last.length;
  return `${text.slice(0, end)},\n${propertyIndent}${property}${text.slice(end)}`;
}

/** The indentation of the first indented property in `text`, or `null` for one-line text. */
function indentUnit(text: string): string | null {
  return /\n([ \t]+)"/.exec(text)?.[1] ?? null;
}

/** Returns the leading whitespace on the line containing `offset`. */
function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, offset))![0];
}
