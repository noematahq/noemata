import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredFragments } from '../helpers/authored_fragments.ts';
import { isObject } from '../helpers/authored_json.ts';

export const BLOCK_FOREACH_MIGRATION = '2026-11-24-block-foreach';

/**
 * Converts `@block/for` blocks in schema version 15 or earlier of the form
 * `{ "each", "as"?, "index_as"?, <block> }` to `@block/foreach` blocks of the
 * form `{ "fragment": { "from", "as": { "row", "index" }, <block> } }`.
 *
 * Preserves the item and index context keys, defaulting to `item` and `index`.
 * Wraps a string `each` in an array because `from` reads strings as table
 * names. Leaves blocks without an object input or `each` unchanged for
 * validation to report.
 */
export function upgradeBlockForeach(file: File, schemaVersion: number): File {
  if (schemaVersion > 15) {
    return file;
  }
  return editAuthoredFragments(file, ({ key, input, path, site }, set) => {
    if (key !== '@block/for' || !isObject(input) || !Object.hasOwn(input, 'each')) {
      return;
    }
    if (Object.hasOwn(site, '@block/foreach')) {
      throw new AuthoredFileError(
        file,
        path,
        'both @block/for and @block/foreach are present; choose one before upgrading.',
      );
    }
    const { each, as: itemKey = 'item', index_as: indexKey = 'index', ...template } = input;
    set(path, undefined);
    set([...path.slice(0, -1), '@block/foreach'], {
      fragment: {
        from: typeof each === 'string' ? [each] : each,
        as: { row: itemKey, index: indexKey },
        ...template,
      },
    });
  });
}
