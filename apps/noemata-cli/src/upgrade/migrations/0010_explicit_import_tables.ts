import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredJSON, isObject } from '../helpers/authored_json.ts';

export const EXPLICIT_IMPORT_TABLES_MIGRATION = '2026-11-06-explicit-import-tables';

/**
 * Refuses a frame whose import omits `tables`, with the authored path of the
 * import. An import that omits `tables` took every concrete table of the
 * imported view, and the migration sees one file, so it cannot list those
 * tables. Schema versions through 15 can hold such an import; any other file
 * is unchanged.
 */
export function upgradeExplicitImportTables(file: File, schemaVersion: number): File {
  if (schemaVersion > 15 || !file.path.endsWith('.frame.json')) {
    return file;
  }
  return editAuthoredJSON(file, (root) => {
    const view = isObject(root) ? root.view : undefined;
    const imports = isObject(view) && isObject(view.imports) ? view.imports : {};
    for (const [frame, entry] of Object.entries(imports)) {
      if (isObject(entry) && !Object.hasOwn(entry, 'tables')) {
        throw new AuthoredFileError(
          file,
          ['view', 'imports', frame],
          `the import of "${frame}" omits \`tables\`, and an import no longer takes every table of the imported view; list the tables the import takes in \`tables\`, then rerun the upgrade.`,
        );
      }
    }
  });
}
