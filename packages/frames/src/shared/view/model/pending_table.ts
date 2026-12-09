import type { QueryTableExpression } from '@noemata/sql/structured_query.ts';

/** A column that the next publication adds to a declared table. */
export interface PendingColumn {
  /** The column type in SQL. */
  readonly type: string;
  /**
   * The column's default expression in the database's SQL, or `null` for a
   * column that the publication adds without a default.
   */
  readonly default: string | null;
}

/**
 * What the next publication adds to the physical table of a `table` entry:
 *
 * - `created`: the database has no such table, and the publication creates
 *   it. A read returns no rows.
 * - `added`: the table lacks declared columns, and publication adds them. A
 *   read returns each column's value after publication. `columns` also holds
 *   the added columns that those columns' defaults read and the entry does
 *   not declare; a read computes them and does not return them.
 */
export type PendingTable =
  | { readonly created: {} }
  | { readonly added: { readonly columns: ReadonlyMap<string, PendingColumn> } };

/**
 * The pending tables of a checkout, by the `<path>#<key>` of each enabled
 * `table` entry whose physical table the next publication creates or adds
 * one of the entry's columns to.
 */
export type PendingTables = ReadonlyMap<string, PendingTable>;

/** Empty pending-table map for a store that reads declared tables as they are. */
export const NO_PENDING_TABLES: PendingTables = new Map();

/**
 * The SQL of a database for the reads of a {@link PendingTable}
 * (`ViewDialect.pendingTables`).
 */
export interface PendingTableDialect {
  /**
   * The table expression that returns no rows and has `columns`, the column
   * types by column name.
   */
  emptyTable(columns: ReadonlyMap<string, string>): QueryTableExpression;
  /**
   * The expression of the value that a row has for `column` after the
   * column is added to the row's table. The expression can read the other
   * columns of the table, as the column's default can.
   */
  addedColumn(column: PendingColumn): string;
}
