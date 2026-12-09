import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';

// TODO: `uniqCombined` and `quantileDD` are ClickHouse aggregate states; the neutral eligibility check should ask the driver whether a state answers a leaf.
/**
 * Stored state for one measure leaf. `state` is the function's partial state;
 * `any` may return different values for the same group after merging.
 */
export type RollupState =
  'sum' | 'min' | 'max' | 'uniqCombined' | 'quantileDD' | 'state' | 'any' | 'series' | 'buckets';

/** One leaf aggregate of a measure and the state the rollup keeps for it. */
export interface RollupLeaf {
  /** The aggregate function or measure kind the definition names, such as `countIf`, `quantile`, or `counter`. */
  function: string;
  state: RollupState;
}

/** A measure as a rollup stores it. */
export interface RollupMeasure {
  /** Key of the measure definition used to derive the stored columns. */
  definition: string;
  leaves: readonly RollupLeaf[];
  /** Whether the stored columns preserve the raw table result. */
  exact: boolean;
  /** Scalar names used by the measure after lowering. */
  names: readonly string[];
}

/** A stored column used for grouping or filtering. */
export interface RollupDimension {
  name: string;
  /** Source row expression stored in this column, over the declaring view table's names. */
  expression: QueryExpressionNode;
  /** The expression the column stores over the source table's physical columns. */
  definition: QueryExpressionNode;
}

/** Engine-independent description of a declared rollup. */
export interface RollupShape {
  /** Content hash used in physical table names. */
  hash: string;
  grain: TimeInterval;
  grainMs: number;
  /** The column holding each row's bucket start. */
  bucket: string;
  /** The expression the buckets are taken from, over the source table's physical columns. */
  timestamp: QueryExpressionNode;
  /** The dimensions, in the rollup's sort order. */
  dimensions: readonly RollupDimension[];
  /** The conjuncts of the rows the rollup keeps, over the source table's physical columns. */
  where: readonly QueryExpressionNode[];
  measures: ReadonlyMap<string, RollupMeasure>;
}
