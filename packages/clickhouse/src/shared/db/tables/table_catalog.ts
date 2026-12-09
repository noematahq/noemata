import type { ResourceSQL } from '../resources/resource_sql.ts';

/** A column as `system.columns` reports it. */
export interface CatalogColumn {
  name: string;
  type: string;
  /** `DEFAULT`, `MATERIALIZED`, `ALIAS`, `EPHEMERAL`, or an empty string for a column without a default. */
  defaultKind: string;
  defaultExpression: string;
  comment: string;
  /** The codec list without the `CODEC(...)` wrapper, or an empty string for a column without one. */
  codec: string;
}

/** A skip index as `system.data_skipping_indices` reports it. */
export interface CatalogIndex {
  name: string;
  /** The index type with its arguments, such as `bloom_filter(0.01)`. */
  type: string;
  expression: string;
  granularity: number;
}

/** A table as the catalog reports it. */
export interface CatalogTable {
  /** The engine name, such as `ReplicatedMergeTree`. */
  engine: string;
  engineFull: string;
  /** The sort key items joined by `, `, or an empty string. */
  sortingKey: string;
  /** The partition key expression, or an empty string. */
  partitionKey: string;
  comment: string;
  /** The columns in table order. */
  columns: readonly CatalogColumn[];
  /** The skip indexes, read for a table with a declared index and empty for any other. */
  indexes: readonly CatalogIndex[];
}

/** What one catalog read reports for the declared tables of a deployment. */
export interface TableCatalog {
  /** The tables that exist among those read, by qualified name. */
  tables: ReadonlyMap<string, CatalogTable>;
  /** The qualified names of the tables whose comment is the owner comment that was read for. */
  owned: readonly string[];
  /** The engine of each database that exists among those of the read tables, by name. */
  databases: ReadonlyMap<string, string>;
}

export interface TableCatalogRequest {
  /** The tables to read, each as `<database>.<name>`. */
  tables: readonly string[];
  /**
   * The tables among `tables` whose skip indexes to read: those with a
   * declared index. `system.data_skipping_indices` needs a `SELECT` grant of
   * its own, which an account that declares no index can lack.
   */
  indexed: readonly string[];
  /** The table comment that records the reading deployment as owner. */
  ownerComment: string;
}

interface TableRow {
  database: string;
  name: string;
  engine: string;
  engine_full: string;
  sorting_key: string;
  partition_key: string;
  comment: string;
}

interface ColumnRow {
  qualified: string;
  name: string;
  type: string;
  default_kind: string;
  default_expression: string;
  comment: string;
  compression_codec: string;
}

interface IndexRow {
  qualified: string;
  name: string;
  type_full: string;
  expr: string;
  granularity: string | number;
}

/**
 * Reads the tables and columns of `request.tables`, the skip indexes of
 * `request.indexed`, the engines of the tables' databases, and the tables
 * whose comment is `request.ownerComment`. The reads run in parallel, one
 * query per system table. `system.tables`, `system.columns`, and
 * `system.databases` return the rows of the objects that the account holds
 * a grant on and need no grant of their own.
 */
export async function readTableCatalog(
  sql: ResourceSQL,
  request: TableCatalogRequest,
  signal: AbortSignal,
): Promise<TableCatalog> {
  const { tables, indexed } = request;
  const databases = [...new Set(tables.map((table) => table.slice(0, table.indexOf('.'))))];
  const none = Promise.resolve([]);
  const [tableRows, columnRows, indexRows, databaseRows] = await Promise.all([
    sql.query<TableRow>(
      `SELECT database, name, engine, engine_full, sorting_key, partition_key, comment
FROM system.tables
WHERE concat(database, '.', name) IN {tables:Array(String)} OR comment = {comment:String}`,
      { tables, comment: request.ownerComment },
      signal,
    ),
    tables.length === 0
      ? none
      : sql.query<ColumnRow>(
          `SELECT concat(database, '.', table) AS qualified, name, type, default_kind, default_expression, comment, compression_codec
FROM system.columns
WHERE qualified IN {tables:Array(String)}
ORDER BY qualified, position`,
          { tables },
          signal,
        ),
    indexed.length === 0
      ? none
      : sql.query<IndexRow>(
          `SELECT concat(database, '.', table) AS qualified, name, type_full, expr, granularity
FROM system.data_skipping_indices
WHERE qualified IN {tables:Array(String)}`,
          { tables: indexed },
          signal,
        ),
    databases.length === 0
      ? none
      : sql.query<{ name: string; engine: string }>(
          'SELECT name, engine FROM system.databases WHERE name IN {databases:Array(String)}',
          { databases },
          signal,
        ),
  ]);
  const requested = new Set(tables);
  const columns = Map.groupBy(columnRows, ({ qualified }) => qualified);
  const indexes = Map.groupBy(indexRows, ({ qualified }) => qualified);
  const read = new Map<string, CatalogTable>();
  const owned: string[] = [];
  for (const row of tableRows) {
    const qualified = `${row.database}.${row.name}`;
    if (row.comment === request.ownerComment) {
      owned.push(qualified);
    }
    if (!requested.has(qualified)) {
      continue;
    }
    read.set(qualified, {
      engine: row.engine,
      engineFull: row.engine_full,
      sortingKey: row.sorting_key,
      partitionKey: row.partition_key,
      comment: row.comment,
      columns: (columns.get(qualified) ?? []).map((column) => ({
        name: column.name,
        type: column.type,
        defaultKind: column.default_kind,
        defaultExpression: column.default_expression,
        comment: column.comment,
        codec: codecList(column.compression_codec),
      })),
      indexes: (indexes.get(qualified) ?? []).map((index) => ({
        name: index.name,
        type: index.type_full,
        expression: index.expr,
        granularity: Number(index.granularity),
      })),
    });
  }
  return {
    tables: read,
    owned: owned.sort(),
    databases: new Map(databaseRows.map(({ name, engine }) => [name, engine])),
  };
}

/** The codec list of `system.columns.compression_codec`, which wraps it in `CODEC(...)`. */
function codecList(compressionCodec: string): string {
  return compressionCodec.startsWith('CODEC(') && compressionCodec.endsWith(')')
    ? compressionCodec.slice('CODEC('.length, -1)
    : compressionCodec;
}
