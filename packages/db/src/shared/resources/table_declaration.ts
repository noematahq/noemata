/** A column of a {@link TableDeclaration}. */
export interface TableColumn {
  /** Column type in the driver's SQL, such as `LowCardinality(String)`. */
  type: string;
  /** Expression for the value of a row inserted without the column. */
  default?: string;
  comment?: string;
  /** Compression codecs in the driver's SQL, such as `Delta(8), ZSTD(1)`. */
  codec?: string;
}

/** A skip index of a {@link TableDeclaration}. */
export interface TableIndex {
  /** Indexed expression over the declared columns, such as `lower(Body)`. */
  expression: string;
  /** Index type in the driver's SQL, such as `bloom_filter(0.01)`. */
  type: string;
  /** Number of index granules that one index entry covers. */
  granularity?: number;
}

/** Row expiry: a row expires `keep` after the value of `column`. */
export interface TableRetention {
  /** A declared column that holds a time. */
  column: string;
  /** A duration such as `30d`. */
  keep: string;
}

/** Options for a table that keeps one row per sort key value. */
export interface ReplacingMergeTreeOptions {
  /** Declared version column whose highest value selects the row to keep. */
  version?: string;
  /** Declared column that marks the kept row as deleted. Requires `version`. */
  is_deleted?: string;
}

/**
 * The engine of a declared table. The names are those of ClickHouse engines,
 * because ClickHouse is the only database whose driver declares tables.
 */
export type TableEngine = { merge_tree: {} } | { replacing_merge_tree: ReplacingMergeTreeOptions };

/** A physical table declared by a resources file's `table` entry. */
export interface TableDeclaration {
  /** Table name. Defaults to the entry key. */
  name?: string;
  /** Database name. Defaults to the deployment's configured default database. */
  database?: string;
  /** Whether publication creates and alters the table. */
  managed: boolean;
  /** Columns by name, in table order. */
  columns: Record<string, TableColumn>;
  engine?: TableEngine;
  /** Sort key expressions over the declared columns, such as `toDateTime(Timestamp)`. */
  order_by?: string[];
  /** Partition key expression over the declared columns, such as `toDate(Timestamp)`. */
  partition_by?: string;
  retention?: TableRetention;
  /** Skip indexes by name. */
  indexes?: Record<string, TableIndex>;
  /** Table settings by name, such as `index_granularity`. */
  settings?: Record<string, string | number>;
}
