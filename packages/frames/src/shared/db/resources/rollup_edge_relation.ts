import { and } from '@noemata/sql/compile/narrowing.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QuerySetOperationNode,
} from '@noemata/sql/query_node.ts';
import type { RollupRangeBounds, RollupRawRows, RollupReadBounds } from './rollup_read.ts';

/**
 * The predicate of a rollup read without raw edges: the level's filters
 * `where`, which read only dimension names, and the buckets in `covered`.
 * A level reads it as the `where` of its table spec over the target.
 */
export function rollupBucketWhere(
  build: QueryBuilder,
  bucket: string,
  where: readonly QueryExpressionNode[],
  covered: RollupRangeBounds,
): QueryExpressionNode {
  return conjunction(
    build,
    where,
    build.timerange(build.ident(bucket), covered.start, covered.end),
  );
}

/** What a rollup read with raw edges reads; see {@link rollupEdgeRelation}. */
export interface RollupEdgeRead {
  /** The target table, which may be qualified by its database. */
  readonly target: string;
  /** The target's bucket column. */
  readonly bucket: string;
  /** The target columns the level reads, which include every dimension that {@link where} reads. */
  readonly columns: readonly string[];
  /** The level's filters, which read only dimension names. */
  readonly where: readonly QueryExpressionNode[];
  /** The rollup's raw rows. */
  readonly raw: RollupRawRows;
  /** The bounds of the read (`rollupReadBounds`), with at least one raw edge. */
  readonly bounds: RollupReadBounds;
}

/**
 * The relation of a rollup read with raw edges: the `UNION ALL` of `columns`
 * from the target's whole buckets of `bounds.covered` and the same columns
 * computed from the raw rows of `bounds.edges`, both under the level's
 * filters `where`.
 */
export function rollupEdgeRelation(
  build: QueryBuilder,
  { target, bucket, columns, where, raw, bounds }: RollupEdgeRead,
): QuerySetOperationNode {
  if (bounds.edges.length === 0) {
    throw new RangeError('A rollup read without raw edges reads the target alone.');
  }
  const stored = build.select({
    items: columns.map((name) => build.selectItem(build.ident(name))),
    from: build.ident(target.split('.')),
    where: rollupBucketWhere(build, bucket, where, bounds.covered),
  });
  const rows = bounds.edges
    .map((edge): QueryExpressionNode => build.timerange(raw.timestamp, edge.start, edge.end))
    .reduce((left, right) => build.binary(left, { or: {} }, right));
  return build.setOperation({
    left: stored,
    operator: { union: {} },
    quantifier: { all: {} },
    right: raw.read(build, columns, where, rows),
  });
}

function conjunction(
  build: QueryBuilder,
  where: readonly QueryExpressionNode[],
  last: QueryExpressionNode,
): QueryExpressionNode {
  let predicate: QueryExpressionNode | undefined;
  for (const conjunct of where) {
    predicate = and(build, predicate, conjunct);
  }
  return and(build, predicate, last)!;
}
