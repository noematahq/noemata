import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredJSON, isObject } from '../helpers/authored_json.ts';

export const RESOURCE_REFERENCES_MIGRATION = '2026-11-07-resource-references';

/** A rollup scalar name defined under `as`. */
const SCALAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Replaces same-file column entry names in projection items with their
 * expressions and in rollup dimensions with
 * `{ "as": { "<key>": "<expression>" } }`. Keeps each column entry and
 * leaves files without matching names unchanged.
 *
 * Refuses entries installed by `use`, entries whose `expression` is absent or
 * not text, entries on a different table alias, and rollup dimensions with
 * invalid scalar names. An overrides file converts only names of its own
 * column entries. In an overrides file, an entry without `table` or `from`
 * inherits the alias from the base file, so the aliases are compared only
 * when both entries set them; publication refuses a converted item that then
 * matches no column entry. Template files remain unchanged because templates
 * use keys from the resources file that applies them.
 */
export function upgradeResourceReferences(file: File, schemaVersion: number): File {
  if (
    schemaVersion > 15 ||
    !(file.path.endsWith('.resources.json') || file.path.endsWith('.resources.overrides.json'))
  ) {
    return file;
  }
  const overrides = file.path.endsWith('.resources.overrides.json');
  return editAuthoredJSON(file, (root, set) => {
    const resources = isObject(root) && isObject(root.resources) ? root.resources : undefined;
    if (resources === undefined) {
      return;
    }
    const entries = Object.entries(resources).filter(
      (pair): pair is [string, Record<string, unknown>] => isObject(pair[1]),
    );
    const names = new Set(
      entries.filter(([, entry]) => isObject(entry.column) || 'use' in entry).map(([key]) => key),
    );
    /** The expression of the column entry `name`, as written against `table`. */
    const expressionOf = (name: string, table: unknown, path: (string | number)[]): string => {
      const entry = resources[name] as Record<string, unknown>;
      if (!isObject(entry.column)) {
        throw new AuthoredFileError(
          file,
          path,
          `"${name}" names a resource that \`use\` installs. Write its row expression here in place of the name, then rerun.`,
        );
      }
      const { expression } = entry.column;
      if (expression === undefined && overrides) {
        throw new AuthoredFileError(
          file,
          path,
          `"${name}" names a column entry whose expression comes from the base file. Write that row expression here in place of the name, then rerun.`,
        );
      }
      if (typeof expression !== 'string') {
        throw new AuthoredFileError(
          file,
          path,
          `"${name}" names a column entry whose expression is not text. Write its row expression here in place of the name, then rerun.`,
        );
      }
      const inherited = overrides && (entry.column.table === undefined || table === undefined);
      if (!inherited && entry.column.table !== table) {
        throw new AuthoredFileError(
          file,
          path,
          `"${name}" names a column entry of table "${String(entry.column.table)}". Write its row expression over this entry's table in place of the name, then rerun.`,
        );
      }
      return expression;
    };
    for (const [key, entry] of entries) {
      if (isObject(entry.projection)) {
        const { projection } = entry;
        for (const field of ['order_by', 'columns'] as const) {
          const items = projection[field];
          if (!Array.isArray(items) || !items.some((item) => names.has(item))) {
            continue;
          }
          set(
            ['resources', key, 'projection', field],
            items.map((item, i) =>
              typeof item === 'string' && names.has(item)
                ? expressionOf(item, projection.table, ['resources', key, 'projection', field, i])
                : item,
            ),
          );
        }
      }
      if (isObject(entry.rollup)) {
        const { rollup } = entry;
        const dimensions = rollup.dimensions;
        if (!Array.isArray(dimensions) || !dimensions.some((field) => names.has(field))) {
          continue;
        }
        set(
          ['resources', key, 'rollup', 'dimensions'],
          dimensions.map((field, i) => {
            if (typeof field !== 'string' || !names.has(field)) {
              return field;
            }
            const path = ['resources', key, 'rollup', 'dimensions', i];
            const expression = expressionOf(field, rollup.from, path);
            if (!SCALAR_NAME.test(field)) {
              throw new AuthoredFileError(
                file,
                path,
                `"${field}" is not a valid name for a rollup dimension. Define the dimension as { "as": { "<name>": "${expression}" } }, then rerun.`,
              );
            }
            return { as: { [field]: expression } };
          }),
        );
      }
    }
  });
}
