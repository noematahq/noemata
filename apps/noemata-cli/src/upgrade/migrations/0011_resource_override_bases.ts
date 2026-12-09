import path from 'node:path';
import { type File, withHash } from '@noemata/cwd/file_system';
import { FRAMES_DIR } from '@noemata/frames-store/get_frame_paths.ts';
import {
  isFileOfKind,
  overlayKindOf,
  overlayPathFor,
  toBasePath,
} from '@noemata/frames-store/file_kinds.ts';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { insertAuthoredProperty, isObject } from '../helpers/authored_json.ts';

export const RESOURCE_OVERRIDE_BASES_MIGRATION = '2026-11-07-resource-override-bases';

const OVERRIDE_SCHEMA = '.data/schemas/resources.overrides.json';

interface ResourcesDocument {
  text: string;
  root: Record<string, unknown>;
  resources: Record<string, unknown>;
}

/**
 * Moves the entries of each `*.resources.overrides.json` file whose base file
 * is absent into the override of the `*.resources.json` file that declares the
 * entry's key, and drops the emptied override. The declaring file is searched
 * in the override's pack directory (`@frames/@<pack>/` or `@frames/+/`), or
 * under the whole `@frames/` tree for an override outside a pack. A key that no
 * file or several files declare is refused, and so is an override with a
 * top-level key other than `$schema` and `resources`. An override whose base
 * file exists, and every other file, is unchanged, so the result does not
 * depend on the schema version.
 */
export function upgradeResourceOverrideBases(
  files: readonly File[],
  _schemaVersion: number,
): File[] {
  const result = new Map(files.map((file) => [file.path, file]));
  const declared = new Map<string, ReadonlySet<string>>();
  for (const file of files) {
    const parsed = isFileOfKind(file.path, 'resources') ? parseResources(file) : null;
    if (parsed !== null) {
      declared.set(file.path, new Set(Object.keys(parsed.resources)));
    }
  }
  const orphans = files
    .filter(
      (file) =>
        overlayKindOf(file.path)?.kind === 'resources' &&
        file.path.startsWith(`${FRAMES_DIR}/`) &&
        !result.has(toBasePath(file.path)!),
    )
    .sort((a, b) => a.path.localeCompare(b.path));
  for (const orphan of orphans) {
    const parsed = parseResources(orphan);
    // Publication validation reports malformed authored files.
    if (parsed !== null) {
      relocate(orphan, parsed, declared, result);
    }
  }
  return [...result.values()];
}

/** The parsed file when its text is JSON whose root object holds a `resources` object. */
function parseResources(file: File): ResourcesDocument | null {
  if (!('string' in file.contents)) {
    return null;
  }
  const text = file.contents.string;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  return isObject(root) && isObject(root.resources)
    ? { text, root, resources: root.resources }
    : null;
}

/** The pack directory of an override under `@frames/`, or `@frames/` for an override outside a pack. */
function searchScope(overridePath: string): string {
  const segments = overridePath.split('/');
  const first = segments[1];
  return segments.length > 2 &&
    first !== undefined &&
    (first.startsWith('@') || first === ROOT_LAYER_PACK_ID)
    ? `${FRAMES_DIR}/${first}/`
    : `${FRAMES_DIR}/`;
}

function relocate(
  orphan: File,
  { root, resources }: ResourcesDocument,
  declared: ReadonlyMap<string, ReadonlySet<string>>,
  result: Map<string, File>,
): void {
  const base = toBasePath(orphan.path)!;
  const absent = `the base file "${base}" of this override is absent`;
  const extra = Object.keys(root).find((key) => key !== '$schema' && key !== 'resources');
  if (extra !== undefined) {
    throw new AuthoredFileError(
      orphan,
      [extra],
      `${absent}, and the override has a top-level key "${extra}" besides \`$schema\` and \`resources\`; move each \`resources\` entry into the override of the file that declares it, then rerun the upgrade.`,
    );
  }
  const scope = searchScope(orphan.path);
  const moves = new Map<string, [string, unknown][]>();
  for (const [key, entry] of Object.entries(resources)) {
    const matches = [...declared]
      .filter(([declaring, keys]) => declaring.startsWith(scope) && keys.has(key))
      .map(([declaring]) => declaring)
      .sort();
    if (matches.length === 0) {
      throw new AuthoredFileError(
        orphan,
        ['resources', key],
        `${absent}, and no \`*.resources.json\` file under "${scope}" declares "${key}"; move the entry into the override of the file that declares the resource, or remove it, then rerun the upgrade.`,
      );
    }
    if (matches.length > 1) {
      throw new AuthoredFileError(
        orphan,
        ['resources', key],
        `${absent}, and "${key}" is declared by ${matches.map((declaring) => `"${declaring}"`).join(', ')}; move the entry into the override of one of them, then rerun the upgrade.`,
      );
    }
    const target = overlayPathFor(matches[0]!)!;
    moves.set(target, [...(moves.get(target) ?? []), [key, entry]]);
  }
  for (const [target, entries] of moves) {
    const existing = result.get(target);
    result.set(
      target,
      existing === undefined
        ? createOverride(target, entries)
        : mergeOverride(orphan, existing, entries),
    );
  }
  result.delete(orphan.path);
}

/** A new override file whose `$schema` is relative to its directory, like a pack-installed override. */
function createOverride(target: string, entries: readonly (readonly [string, unknown])[]): File {
  const $schema = path.posix.relative(path.posix.dirname(target), OVERRIDE_SCHEMA);
  const text = JSON.stringify({ $schema, resources: Object.fromEntries(entries) }, null, 2);
  return withHash({ path: target, contents: { string: `${text}\n` } });
}

/** Adds the moved entries to an existing override, keeping its text and an identical entry it already has. */
function mergeOverride(
  orphan: File,
  target: File,
  entries: readonly (readonly [string, unknown])[],
): File {
  const parsed = parseResources(target);
  if (parsed === null) {
    throw new AuthoredFileError(
      orphan,
      ['resources'],
      `the base file "${toBasePath(orphan.path)!}" of this override is absent, and "${target.path}", which receives its entries, is not a JSON object with a \`resources\` object; repair that file, then rerun the upgrade.`,
    );
  }
  let text = parsed.text;
  for (const [key, entry] of entries) {
    if (!Object.hasOwn(parsed.resources, key)) {
      text = insertAuthoredProperty(text, ['resources'], key, entry);
    } else if (JSON.stringify(parsed.resources[key]) !== JSON.stringify(entry)) {
      throw new AuthoredFileError(
        orphan,
        ['resources', key],
        `the base file "${toBasePath(orphan.path)!}" of this override is absent, and "${target.path}" sets "${key}" to other values; keep one of the two entries, then rerun the upgrade.`,
      );
    }
  }
  return text === parsed.text
    ? target
    : withHash({ path: target.path, contents: { string: text } });
}
