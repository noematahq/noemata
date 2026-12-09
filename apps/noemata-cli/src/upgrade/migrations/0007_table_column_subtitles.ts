import type { JSONPath } from 'jsonc-parser';
import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredFragments } from '../helpers/authored_fragments.ts';
import { isObject } from '../helpers/authored_json.ts';

export const TABLE_COLUMN_SUBTITLES_MIGRATION = '2026-10-27-table-column-subtitles';

/**
 * Renames the per-row `description` of `@block/table` and `@block/kv` value
 * columns to `subtitle`. Schema versions through 14 read a value column's
 * `description` as the line beneath the cell value; version 15 reads it as a
 * header tooltip. Template and block columns had no per-row `description`.
 */
export function upgradeTableColumnSubtitles(file: File, schemaVersion: number): File {
  if (schemaVersion >= 15) {
    return file;
  }
  return editAuthoredFragments(file, ({ key, input, path }, set) => {
    const renameColumns = (columns: unknown, columnsPath: JSONPath) => {
      if (!Array.isArray(columns)) {
        return;
      }
      columns.forEach((column: unknown, index) => {
        if (!isObject(column) || !Object.hasOwn(column, 'value')) {
          return;
        }
        if (!Object.hasOwn(column, 'description')) {
          return;
        }
        const columnPath = [...columnsPath, index];
        if (Object.hasOwn(column, 'subtitle')) {
          throw new AuthoredFileError(
            file,
            columnPath,
            `the column has both \`description\` and \`subtitle\`; keep one per-row line before upgrading.`,
          );
        }
        const subtitle = column.description;
        set([...columnPath, 'description'], undefined);
        set([...columnPath, 'subtitle'], subtitle);
      });
    };
    if (!isObject(input)) {
      return;
    }
    if (key === '@block/table') {
      renameColumns(input.columns, [...path, 'columns']);
    } else if (key === '@block/kv') {
      renameColumns(input.columns, [...path, 'columns']);
      if (Array.isArray(input.sections)) {
        input.sections.forEach((section: unknown, index) => {
          if (isObject(section)) {
            renameColumns(section.columns, [...path, 'sections', index, 'columns']);
          }
        });
      }
    }
  });
}
