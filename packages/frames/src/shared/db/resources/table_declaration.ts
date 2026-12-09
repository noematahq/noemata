import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { DeclaredTable } from '../../view/model/declared_table.ts';
import type { PendingTable } from '../../view/model/pending_table.ts';

/** A `table` entry of a resources file. */
export interface ResolvedTableDeclaration {
  /** The entry key. */
  key: string;
  /** Pointer of the entry's `table` object in the resources file. */
  pointer: string;
  /** The table's name: the authored `name`, or the entry key. */
  name: string;
  enabled: boolean;
  /** The entry's fields, with `managed` and `retention` evaluated. */
  table: TableDeclaration;
  /**
   * Whether the entry's `retention` is a resource expression. The file then
   * has no `column` or `keep` field, so an issue of the evaluated retention
   * points at `retention`.
   */
  retentionEvaluated: boolean;
}

/** An enabled `table` entry as publication compares it with the database catalog. */
export interface PublishedTable {
  /** The entry as `<path>#<key>`. */
  resource: string;
  /** The table's name: the authored `name`, or the entry key. */
  name: string;
  /** The entry's fields, with `managed` and `retention` evaluated. */
  table: TableDeclaration;
}

/**
 * Returns the table name as authored: `<database>.<name>`, or `<name>` in the
 * deployment's default database.
 */
export function declaredTableName(
  declaration: Pick<ResolvedTableDeclaration, 'name' | 'table'>,
): string {
  const { database } = declaration.table;
  return database === undefined ? declaration.name : `${database}.${declaration.name}`;
}

/**
 * The physical table and the column types of `declaration`, as the view
 * tables of the frame that hosts the entry read them. `pending` is what the
 * next publication adds to the database for the table, or `null` for a table
 * that is read from the database as it is.
 */
export function declaredTableOf(
  declaration: Pick<ResolvedTableDeclaration, 'name' | 'table'>,
  pending: PendingTable | null,
): DeclaredTable {
  return {
    name: declaration.name,
    table: declaredTableName(declaration),
    columns: new Map(
      Object.entries(declaration.table.columns).map(([name, column]) => [name, column.type]),
    ),
    pending,
  };
}
