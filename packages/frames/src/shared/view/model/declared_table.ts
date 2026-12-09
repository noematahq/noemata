import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import type { PendingColumn, PendingTable, PendingTableDialect } from './pending_table.ts';

const NO_ADDED_COLUMNS: ReadonlyMap<string, PendingColumn> = new Map();

/**
 * An enabled `table` entry of a resources file, as the view tables of the
 * frame that hosts the file read it.
 */
export interface DeclaredTable {
  /** The table's name without its database: the name a `from` reads. */
  readonly name: string;
  /** The physical table: `<database>.<name>`, or `<name>` in the default database. */
  readonly table: string;
  /** The declared column types by column name, in declaration order. */
  readonly columns: ReadonlyMap<string, string>;
  /**
   * What the next publication adds to {@link table} when the store marks the
   * entry as pending, or `null` when the table is read from the database as is.
   */
  readonly pending: PendingTable | null;
}

/**
 * The enabled `table` entries of the resources files a frame hosts, by
 * {@link DeclaredTable.name}.
 */
export type DeclaredTables = ReadonlyMap<string, DeclaredTable>;

/** The declared tables of a frame whose resources files declare none. */
export const NO_DECLARED_TABLES: DeclaredTables = new Map();

/**
 * The query level that selects each declared column of `declared` by name
 * from its physical table. The level reads no window, so it is an
 * `unbound_query`.
 *
 * A pending table is read as the next publication leaves it, in the SQL of
 * `dialect`: a table that the publication creates is read as the empty
 * table with the declared columns, and a column that the publication adds
 * is selected as the value the table's rows have for it afterwards. When a
 * default of an added column reads an added column that `declared` does not
 * declare, a nested level computes that column and the level selects the
 * declared columns from it.
 */
export function declaredTableLevel(
  declared: DeclaredTable,
  dialect: PendingTableDialect,
): ViewTaggedQuery {
  const { pending } = declared;
  const names = [...declared.columns.keys()];
  if (pending !== null && 'created' in pending) {
    return {
      unbound_query: {
        select: names.map((identifier) => ({ identifier })),
        from: dialect.emptyTable(declared.columns),
      },
    };
  }
  const added = pending?.added.columns ?? NO_ADDED_COLUMNS;
  const undeclared = [...added].filter(([name]) => !declared.columns.has(name));
  const level: ViewTaggedQuery = {
    unbound_query: {
      select: [
        ...names.map((identifier) => {
          const column = added.get(identifier);
          return column === undefined
            ? { identifier }
            : aliasedSelectItem(identifier, dialect.addedColumn(column));
        }),
        ...undeclared.map(([name, column]) => aliasedSelectItem(name, dialect.addedColumn(column))),
      ],
      from: declared.table,
    },
  };
  return undeclared.length === 0
    ? level
    : { unbound_query: { select: names.map((identifier) => ({ identifier })), from: level } };
}

/**
 * Returns the level that the CTE of a relation selects `FROM` when the
 * relation reads the pending table `declared` directly:
 * {@link declaredTableLevel} under the table's name as its alias, so a view
 * expression that qualifies a column with the table's name resolves as it
 * does over the table.
 */
export function pendingTableLevel(
  declared: DeclaredTable,
  dialect: PendingTableDialect,
): ViewTaggedQuery {
  return { query: { from: declaredTableLevel(declared, dialect), as: declared.name } };
}
