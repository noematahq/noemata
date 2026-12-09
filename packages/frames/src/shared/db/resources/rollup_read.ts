import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryQueryExpressionNode,
} from '@noemata/sql/query_node.ts';

/** The start and end expressions of a half-open range of epoch milliseconds. */
export interface RollupRangeBounds {
  readonly start: QueryExpressionNode;
  readonly end: QueryExpressionNode;
}

/**
 * The bounds a rollup read of one level compares its bucket and raw
 * timestamp with: the level's window, the whole buckets inside it, and each
 * raw edge in window order. Without raw edges, `covered` is `window`.
 */
export interface RollupReadBounds {
  readonly window: RollupRangeBounds;
  readonly covered: RollupRangeBounds;
  readonly edges: readonly RollupRangeBounds[];
}

/**
 * Reads rollup columns from the raw rows of the rollup's source table, as
 * the rollup's dialect computes them. The ClickHouse implementation is
 * `ClickHouseRollupRawRows`.
 */
export interface RollupRawRows {
  /** The raw timestamp the rollup takes its buckets from, over the source table's columns. */
  readonly timestamp: QueryExpressionNode;
  /**
   * The select of the target columns `columns`, in order, computed from the
   * source rows that `rows` and the rollup's own filter keep, grouped by
   * bucket and dimensions, and filtered by `where`. Each conjunct of
   * `where` reads only dimension names, which the select reads as the
   * dimensions' definitions; `columns` holds every dimension that `where`
   * reads. `rows` reads only {@link timestamp} and placeholders.
   */
  read(
    build: QueryBuilder,
    columns: readonly string[],
    where: readonly QueryExpressionNode[],
    rows: QueryExpressionNode,
  ): QueryQueryExpressionNode;
}
