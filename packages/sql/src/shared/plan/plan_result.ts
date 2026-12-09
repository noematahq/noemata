/** Why the in-memory planner sends a statement to the database, as a fixed `snake_case` keyword. */
export type InMemoryRemoteKeyword =
  | 'aggregate_output_names'
  | 'ambiguous_column'
  | 'array_join_array'
  | 'array_join_arrays'
  | 'cursor_range'
  | 'distinct'
  | 'duplicate_output_name'
  | 'duplicate_scalar_with'
  | 'empty_projection'
  | 'existing_window'
  | 'group_by_expression'
  | 'group_by_position'
  | 'grouping_sets'
  | 'having_expression'
  | 'having_without_grouping'
  | 'hidden_column_name'
  | 'join_correlation_names'
  | 'join_equality_key'
  | 'join_key_types'
  | 'join_nesting'
  | 'join_on_expression'
  | 'join_output_aliases'
  | 'join_star_projection'
  | 'join_unmatched_semantics'
  | 'join_using'
  | 'missing_from'
  | 'named_window'
  | 'nested_column_path'
  | 'nesting_depth'
  | 'non_window_expression'
  | 'not_external_table'
  | 'opaque_source'
  | 'order_by_expression'
  | 'order_by_form'
  | 'order_by_nulls'
  | 'order_by_scalar_with'
  | 'order_by_type'
  | 'projection_item'
  | 'projection_result_type'
  | 'qualified_star'
  | 'qualified_table'
  | 'row_count_form'
  | 'row_count_literal'
  | 'row_count_parameter'
  | 'row_count_range'
  | 'row_number_order'
  | 'scalar_with_alias_conflict'
  | 'scalar_with_column_conflict'
  | 'scalar_with_scope'
  | 'select_aggregate'
  | 'select_expression'
  | 'select_star_aggregation'
  | 'set_operation'
  | 'set_operation_clause'
  | 'set_operation_with'
  | 'shadowed_column'
  | 'source_column_aliases'
  | 'statement_kind'
  | 'table_function'
  | 'table_with'
  | 'unknown_column'
  | 'union_column_count'
  | 'union_column_types'
  | 'unqualifiable_column'
  | 'unsupported_clause'
  | 'unsupported_function'
  | 'where_expression'
  | 'window_alias'
  | 'window_clause'
  | 'window_frame'
  | 'window_function'
  | 'window_nulls'
  | 'window_order_expression'
  | 'window_partition_expression';

/** A fixed planner keyword and a description that may name the affected query part. */
export interface RemoteReason {
  keyword: InMemoryRemoteKeyword;
  reason: string;
}

/** A planning result containing either a value or a database-fallback reason. */
export type Result<T> = { ok: T } | { remote: RemoteReason };

export function ok<T>(value: T): { ok: T } {
  return { ok: value };
}

export function remote(keyword: InMemoryRemoteKeyword, reason: string): { remote: RemoteReason } {
  return { remote: { keyword, reason } };
}

/** The planning result of the fallback reason `reason`. */
export function remoteFor(reason: RemoteReason): { remote: RemoteReason } {
  return { remote: reason };
}
