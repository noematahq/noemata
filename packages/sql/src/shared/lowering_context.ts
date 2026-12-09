import type { QueryLowerings } from './query_catalogs.ts';

/** The inputs of a node's `lower` that are not nodes. */
export interface LoweringContext {
  /** The lowering tables that macros read. */
  readonly catalogs: QueryLowerings;
}
