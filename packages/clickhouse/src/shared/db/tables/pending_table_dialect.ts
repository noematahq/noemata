import { quoteIdentifier, quoteString } from '@noemata/clickhouse-sql/text.ts';
import type { PendingTableDialect } from '@noemata/frames/shared/view/model/pending_table.ts';

/**
 * The ClickHouse reads of a declared table that the next publication creates
 * or adds columns to.
 *
 * A table that the publication creates is read as `null('<structure>')`.
 * The `null` table function returns no rows with the columns of the
 * structure and needs no privilege on a table.
 *
 * A column that the publication adds is read as its default converted to
 * the column's type, or as `defaultValueOfTypeName('<type>')` for a column
 * without a default. A row written before an `ADD COLUMN` returns the same
 * value: ClickHouse evaluates the default when it reads the row.
 */
export const clickhousePendingTables: PendingTableDialect = {
  emptyTable: (columns) => ({
    table_function: {
      name: 'null',
      arguments: [
        quoteString(
          Array.from(columns, ([name, type]) => `${quoteIdentifier(name)} ${type}`).join(', '),
        ),
      ],
    },
  }),
  addedColumn: (column) =>
    column.default === null
      ? `defaultValueOfTypeName(${quoteString(column.type)})`
      : `CAST(${column.default}, ${quoteString(column.type)})`,
};
