import isEqual from 'lodash-es/isEqual.js';
import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredJSON, isObject } from '../helpers/authored_json.ts';

export const VIEW_PARAMETERS_MIGRATION = '2026-11-03-view-parameters';

/** A `where` as authored: SQL text, or a fragment with its `{name:Type}` bindings. */
interface WhereFragment {
  sql: string;
  parameters: Record<string, unknown>;
}

/**
 * Converts a frame's view to the format with parameterized tables. An
 * import's `disable_auto_scope` moves onto each table the import lists. A
 * view's `where` and `with` move onto each import and onto each table that
 * reads a physical table; a table that derives from a sibling or from an
 * imported table inherits them from its base. An import that opts out without
 * listing tables, a `with` name a table or import already defines, a `where`
 * binding a table or import binds to another value, a table whose `from` may
 * name a table of an import that omits `tables`, and an import's `overrides`
 * or `params` need the author's intent and are refused with the authored
 * path. Schema versions through 15 can hold
 * the old format; a file without the old fields is unchanged.
 */
export function upgradeViewParameters(file: File, schemaVersion: number): File {
  if (schemaVersion > 15 || !file.path.endsWith('.frame.json')) {
    return file;
  }
  return editAuthoredJSON(file, (root, set) => {
    const view = isObject(root) ? root.view : undefined;
    if (!isObject(view)) {
      return;
    }
    const tables = isObject(view.tables) ? view.tables : {};
    const imports = isObject(view.imports) ? view.imports : {};

    for (const [frame, entry] of Object.entries(imports)) {
      if (!isObject(entry)) {
        continue;
      }
      const path = ['view', 'imports', frame] as const;
      for (const field of ['overrides', 'params'] as const) {
        if (Object.hasOwn(entry, field)) {
          throw new AuthoredFileError(
            file,
            [...path, field],
            `an import's \`${field}\` is no longer supported; ` +
              (field === 'overrides'
                ? "declare the overridden table as a `parameterized_table` in its frame and bind it in this import's `tables` map, or derive a table here."
                : "write the bound values into this import's `where`."),
          );
        }
      }
      if (entry.disable_auto_scope === true) {
        if (!Array.isArray(entry.tables)) {
          throw new AuthoredFileError(
            file,
            [...path, 'disable_auto_scope'],
            'an import opts out of route scoping without listing its tables; list the tables in `tables`, then rerun the upgrade.',
          );
        }
        set(
          [...path, 'tables'],
          Object.fromEntries(
            entry.tables.map((table) => [String(table), { disable_auto_scope: true }]),
          ),
        );
      }
      if (Object.hasOwn(entry, 'disable_auto_scope')) {
        set([...path, 'disable_auto_scope'], undefined);
      }
    }

    const where = Object.hasOwn(view, 'where') ? view.where : undefined;
    const scalars = Object.hasOwn(view, 'with') ? view.with : undefined;
    if (where === undefined && scalars === undefined) {
      return;
    }
    const shared = isObject(scalars) ? scalars : {};
    const bases = new Set(Object.keys(tables));
    let opaque = false;
    for (const entry of Object.values(imports)) {
      const taken = isObject(entry) ? entry.tables : undefined;
      if (Array.isArray(taken)) {
        taken.forEach((name) => bases.add(String(name)));
      } else if (isObject(taken)) {
        Object.keys(taken).forEach((name) => bases.add(name));
      } else {
        opaque = true;
      }
    }

    for (const [alias, table] of Object.entries(tables)) {
      const body = tableBody(table);
      if (body === null) {
        continue;
      }
      const path = ['view', 'tables', alias, ...body.path] as const;
      const reads = readsOf(alias, body.value.from, bases);
      if (reads === 'base') {
        continue;
      }
      if (reads === 'unknown' && opaque) {
        throw new AuthoredFileError(
          file,
          [...path, 'from'],
          "the view's `where` and `with` cannot be placed on this table: `from` names no table of this view, and an import that omits `tables` may carry a table of that name; list the tables each import takes, then rerun the upgrade.",
        );
      }
      if (where !== undefined) {
        set([...path, 'where'], mergedWhere(file, [...path, 'where'], where, body.value.where));
      }
      if (scalars !== undefined) {
        set([...path, 'with'], mergedScalars(file, [...path, 'with'], body.value.with, shared));
      }
    }
    for (const [frame, entry] of Object.entries(imports)) {
      if (!isObject(entry)) {
        continue;
      }
      const path = ['view', 'imports', frame] as const;
      if (where !== undefined) {
        set([...path, 'where'], mergedWhere(file, [...path, 'where'], where, entry.where));
      }
      if (scalars !== undefined) {
        set([...path, 'with'], mergedScalars(file, [...path, 'with'], entry.with, shared));
      }
    }
    if (where !== undefined) {
      set(['view', 'where'], undefined);
    }
    if (scalars !== undefined) {
      set(['view', 'with'], undefined);
    }
  });
}

/** The body of a `table` or `timeseries` entry and its path below the entry. */
function tableBody(
  table: unknown,
): { path: readonly string[]; value: Record<string, unknown> } | null {
  if (!isObject(table)) {
    return null;
  }
  for (const kind of ['table', 'timeseries']) {
    const body = table[kind];
    if (isObject(body)) {
      return { path: [kind], value: body };
    }
  }
  return null;
}

/**
 * What a table's `from` reads: a table of the view (`bases` holds the sibling
 * tables and the tables the imports list), a physical table, or a name that
 * is physical unless an import that omits `tables` carries it. A tagged query
 * level is judged by its root `from`.
 */
function readsOf(
  alias: string,
  from: unknown,
  bases: ReadonlySet<string>,
): 'base' | 'physical' | 'unknown' {
  if (from === undefined) {
    return 'physical';
  }
  if (typeof from === 'string') {
    if (from === alias) {
      return 'physical';
    }
    return bases.has(from) ? 'base' : 'unknown';
  }
  if (!isObject(from)) {
    return 'physical';
  }
  if ('extend' in from) {
    return 'base';
  }
  const level = from.query ?? from.unbound_query;
  return isObject(level) ? readsOf(alias, level.from, bases) : 'physical';
}

/**
 * `own` with the view's `where` AND-combined in front of it. The bindings of
 * both are kept; a name both bind to different values is refused.
 */
function mergedWhere(
  file: File,
  path: readonly string[],
  shared: unknown,
  own: unknown,
): string | WhereFragment {
  const outer = whereFragment(shared);
  if (own === undefined) {
    return Object.keys(outer.parameters).length === 0 ? outer.sql : outer;
  }
  const inner = whereFragment(own);
  const parameters = { ...inner.parameters };
  for (const [name, value] of Object.entries(outer.parameters)) {
    if (Object.hasOwn(parameters, name) && !isEqual(parameters[name], value)) {
      throw new AuthoredFileError(
        file,
        [...path, 'parameters', name],
        `the view's \`where\` and this \`where\` bind \`${name}\` to different values; rename one, then rerun the upgrade.`,
      );
    }
    parameters[name] = value;
  }
  const sql = `(${outer.sql}) AND (${inner.sql})`;
  return Object.keys(parameters).length === 0 ? sql : { sql, parameters };
}

/** An authored `where` as a fragment; text has no bindings. */
function whereFragment(where: unknown): WhereFragment {
  if (typeof where === 'string') {
    return { sql: where, parameters: {} };
  }
  if (isObject(where) && typeof where.sql === 'string') {
    return { sql: where.sql, parameters: isObject(where.parameters) ? where.parameters : {} };
  }
  return { sql: String(where), parameters: {} };
}

/** `own` with the view's `with` entries added; a name both define is refused. */
function mergedScalars(
  file: File,
  path: readonly string[],
  own: unknown,
  shared: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = isObject(own) ? { ...own } : {};
  for (const [name, scalar] of Object.entries(shared)) {
    if (Object.hasOwn(merged, name)) {
      throw new AuthoredFileError(
        file,
        [...path, name],
        `the view's \`with\` and this \`with\` both define \`${name}\`; rename one, then rerun the upgrade.`,
      );
    }
    merged[name] = scalar;
  }
  return merged;
}
