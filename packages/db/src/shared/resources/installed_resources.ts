import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';

/** The resources entry that installed an object. */
export interface ResourceOwner {
  /** The declaring entry, as `<path>#<key>`. */
  declaration: string;
  /** Frame ID associated with the resources file that declares this resource. */
  frame_id: string;
}

/**
 * A column the database stores for an expression over the table's row, such
 * as a ClickHouse `MATERIALIZED` column over a Map subscript. `expression` is
 * the stored expression as the dialect parsed it from the catalog.
 */
export interface InstalledColumn {
  name: string;
  expression: QueryExpressionNode;
  /** The column's type as the catalog spells it. */
  type: string;
  /**
   * Whether the column holds the values of `expression` unchanged: its type is
   * the expression's type, apart from a `LowCardinality` wrapper. A column
   * whose type converts the values, such as `UInt64` over a `String`
   * subscript, does not stand in for the expression.
   */
  exact: boolean;
  /**
   * Whether the column holds the value a query computes for `expression` over
   * the same row: `false` when the expression depends on the inserting
   * session's time zone or calls a function that can return a different value
   * for the same row, such as `now()`. A query does not read such a column.
   */
  substitutable: boolean;
  /**
   * For an `expression` of the form `if(condition, branch, default)` whose
   * branch values have the column's type: the condition and the branch. The
   * column holds the branch's value in every row where the condition holds.
   * `null` for any other expression.
   */
  scoped: { condition: QueryExpressionNode; expression: QueryExpressionNode } | null;
  /** Whether the ledger marks the column for removal after its retention window. */
  retired: boolean;
  /**
   * The entry that installed the column, or `null` for a column the ledger
   * does not record, such as one the exporter created.
   */
  owner: StoredColumnOwner | null;
  /**
   * Whether the parts that existed before the object was added hold it: `false`
   * while the ledger records its `MATERIALIZE` mutation as unfinished.
   */
  materialized: boolean;
}

/** The entry that installed a stored column and the expression recorded in the ledger. */
export interface StoredColumnOwner extends ResourceOwner {
  /**
   * The stored expression as the installer wrote it. The catalog can spell
   * `InstalledColumn.expression` differently, such as ClickHouse's `nullIf`
   * for `nullif`.
   */
  expression: QueryExpressionNode;
}

/** A skip index on the table, with the expression it indexes. */
export interface InstalledIndex {
  name: string;
  expression: QueryExpressionNode;
  /** The index type as the catalog spells it, such as `bloom_filter(0.01)` or `text(tokenizer = 'array')`. */
  type: string;
  /** The entry that installed the index, or `null` for one the ledger does not record. */
  owner: ResourceOwner | null;
  /**
   * Whether the parts that existed before the object was added hold it: `false`
   * while the ledger records its `MATERIALIZE` mutation as unfinished.
   */
  materialized: boolean;
}

/**
 * A projection on the table. `columns` is the set of physical columns the
 * projection stores, or `'all'` for a `SELECT *` projection, which stores every
 * ordinary column and no materialized column.
 */
export interface InstalledProjection {
  name: string;
  columns: ReadonlySet<string> | 'all';
  orderBy: readonly QueryExpressionNode[];
  /** The entry that installed the projection, or `null` for one the ledger does not record. */
  owner: ResourceOwner | null;
  /**
   * Whether the parts that existed before the object was added hold it: `false`
   * while the ledger records its `MATERIALIZE` mutation as unfinished.
   */
  materialized: boolean;
}

/** A dimension of a rollup: the target column and the expression over the source row it stores. */
export interface InstalledRollupDimension {
  /** The target's column, named as the declaration names the dimension. */
  name: string;
  /** The expression over the source table's row; an identifier for a physical column. */
  expression: QueryExpressionNode;
}

/**
 * A rollup of the table: a pre-aggregated physical table keyed by a time
 * bucket and a set of dimension expressions, storing the named measures.
 * `ready` is false while the rollup is being created or backfilled.
 */
export interface InstalledRollup {
  /** The hashed target table a query reads. */
  table: string;
  /** The stable view name people and other tools read, without the hash. */
  name: string;
  /** The content hash in the target's name. */
  hash: string;
  grainMs: number;
  /** Target columns whose discovered types contain nullable values. */
  nullableColumns: ReadonlySet<string>;
  /** The dimensions, in the rollup's sort order. */
  dimensions: readonly InstalledRollupDimension[];
  /** The measures the declaration names. */
  measures: ReadonlySet<string>;
  /**
   * The {@link hash} of the finer rollup of the same table this rollup is
   * built from, or `null` for a rollup of the table's own rows.
   */
  from: string | null;
  /** Whether the backfill completed, so the rollup holds every row of `covered`. */
  ready: boolean;
  /** Whether the ledger marks the rollup for removal after its retention window. */
  retired: boolean;
  /**
   * The time range the rollup holds rows for, in epoch milliseconds: the
   * backfilled range joined with what the materialized view has written
   * since the cutover. `null` before the backfill has started.
   */
  covered: { fromMs: number; toMs: number } | null;
  /** Rollup retention in milliseconds, or `null` without a TTL. */
  retentionMs: number | null;
  /** Stores the rollup definition as expressions over the source table's physical columns. */
  definition: InstalledRollupDefinition;
  /** The entry that installed the rollup. */
  owner: ResourceOwner;
}

/**
 * What a rollup stores, each part an expression over the source table's
 * physical columns with every scalar of the declaring view expanded.
 */
export interface InstalledRollupDefinition {
  /** The column the buckets are taken from. */
  timestamp: QueryExpressionNode;
  /** Each dimension's target column and the expression it stores. */
  dimensions: readonly { name: string; definition: QueryExpressionNode }[];
  /** The conjuncts of the rows the rollup keeps. */
  where: readonly QueryExpressionNode[];
  /** Each stored column and the aggregate state it holds over the kept rows of a bucket. */
  states: readonly InstalledRollupState[];
}

/** A stored column of a rollup and the state it holds. */
export interface InstalledRollupState {
  name: string;
  /** The state over one bucket's kept rows, as the source table's rows compute it. */
  definition: QueryExpressionNode;
  /** How the database merges the state across buckets, as the dialect encodes it. */
  merge: string;
}

/**
 * Resources discovered for a physical table, including query alternatives
 * and scan-predicate constraints. `columns` maps each stored expression's
 * definition key, in the driver's dialect's comparison form, to its installed
 * column.
 */
export interface InstalledResources {
  columns: ReadonlyMap<string, InstalledColumn>;
  indexes: readonly InstalledIndex[];
  projections: readonly InstalledProjection[];
  rollups: readonly InstalledRollup[];
  /**
   * The physical columns a predicate narrowing the table's scan may not read.
   * For ClickHouse these are the columns a text index covers: a `WHERE` over
   * one is read from the index before a projection is chosen, so a scan
   * narrowed by it uses no projection.
   */
  /** Columns text indexes prevent a narrowed scan from reading. */
  unnarrowable: ReadonlySet<string>;
  /**
   * Names of the table columns listed by the catalog. An empty set means the
   * catalog lists no columns, as when the table is missing or not visible to
   * the database user.
   */
  physicalColumns: ReadonlySet<string>;
}

/** Empty discovery data; an empty `physicalColumns` set leaves column availability unknown. */
export const NO_INSTALLED_RESOURCES: InstalledResources = {
  columns: new Map(),
  indexes: [],
  projections: [],
  rollups: [],
  unnarrowable: new Set(),
  physicalColumns: new Set(),
};
