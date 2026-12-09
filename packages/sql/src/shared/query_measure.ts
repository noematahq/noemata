import type { InternedHolder, InternedMark } from './interned_mark.ts';
import type { QueryExpressionNode } from './query_node.ts';

/** A measure whose authored definition is lowered into ordinary expressions before rendering. */
export abstract class QueryMeasure implements InternedHolder {
  /** Plain data that defines the measure. Its own fields determine the keys of a measure node. */
  abstract readonly definition: unknown;
  /** The expressions and scalar references the definition reads. */
  abstract get operands(): QueryExpressionNode[];
  /**
   * Passes the operands that the measure has built to `mark`. A measure that
   * builds its operands on the first read passes none before that read.
   */
  abstract markInterned(mark: InternedMark): void;
}
