import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';

/**
 * Whether a query can read `column` from a table whose catalog lists
 * `installed.physicalColumns`. `system.columns` omits virtual columns, which
 * ClickHouse names with a leading underscore (`_partition_id`), and the
 * subcolumns of a listed column (`details.region` of a tuple, `j.a.b` of a
 * JSON column, `n.null` of a nullable column), so both count as readable. A
 * table whose catalog lists no column can read any name.
 */
export function clickhouseReadsColumn(
  { physicalColumns }: InstalledResources,
  column: string,
): boolean {
  if (physicalColumns.size === 0 || physicalColumns.has(column) || column.startsWith('_')) {
    return true;
  }
  for (const listed of physicalColumns) {
    if (column.startsWith(`${listed}.`)) {
      return true;
    }
  }
  return false;
}
