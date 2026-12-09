import type { QueryParamType } from '@noemata/sql/query_node.ts';

/** Equality (`filter to`) or inequality (`exclude`) against a single value. */
export type FieldFilterOperator = 'eq' | 'neq';

/** A request to filter a view column by equality or inequality with one value. */
export interface FieldFilterRequest {
  /** The view column or scalar-binding name to filter on. */
  column: string;
  /** The raw value to compare against, bound as a parameter of {@link type}. */
  value: unknown;
  operator: FieldFilterOperator;
  /** Logical/native parameter type for {@link value}. Defaults to `string`. */
  type?: QueryParamType;
  /** Restrict the predicate to specific view table identifiers. */
  tables?: string[];
}

/**
 * A view column a block can filter the frame on, with the view tables that
 * carry it. `tables` is never empty.
 */
export interface FieldFilterTarget {
  column: string;
  tables: string[];
}

/**
 * A {@link FieldFilterRequest} raised from a block's own data. The predicate
 * applies only to `tables`: a frame-wide predicate on a column that some view
 * tables lack fails every query that reads those tables.
 */
export type ScopedFieldFilterRequest = FieldFilterRequest & FieldFilterTarget;
