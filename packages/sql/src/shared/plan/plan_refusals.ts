import type { RemoteReason } from './plan_result.ts';

/** The reasons the planner or the typer give when an expression of a clause does not plan or type. */
export const WHERE_EXPRESSION: RemoteReason = {
  keyword: 'where_expression',
  reason: 'WHERE contains an expression or type not supported in memory',
};

export const PROJECTION_RESULT_TYPE: RemoteReason = {
  keyword: 'projection_result_type',
  reason: 'the projection result type is not supported in memory',
};

export const SELECT_EXPRESSION: RemoteReason = {
  keyword: 'select_expression',
  reason: 'SELECT contains an expression not supported in memory',
};

/**
 * The reason a projection item whose expression has the node kind `kind`
 * does not plan or type, when the type rules refused nothing; `call` is the
 * name of a function call.
 */
export function unsupportedItem(
  kind: string,
  call: string | readonly string[] | null,
): RemoteReason {
  return call === null
    ? { keyword: 'projection_item', reason: `a ${kind} projection item is not supported in memory` }
    : {
        keyword: 'unsupported_function',
        reason: `function "${String(call)}" is not supported in memory`,
      };
}

export const ARRAY_JOIN_ARRAY: RemoteReason = {
  keyword: 'array_join_array',
  reason: 'the arrayJoin operand is not an array of a type supported in memory',
};

export const WINDOW_FUNCTION: RemoteReason = {
  keyword: 'window_function',
  reason: 'the window function is not supported in memory',
};

export const WINDOW_PARTITION_EXPRESSION: RemoteReason = {
  keyword: 'window_partition_expression',
  reason: 'a PARTITION BY expression is not supported in memory',
};

export const WINDOW_ORDER_EXPRESSION: RemoteReason = {
  keyword: 'window_order_expression',
  reason: 'an ORDER BY expression is not supported in memory',
};

export const ORDER_BY_MAP: RemoteReason = {
  keyword: 'order_by_type',
  reason: 'ORDER BY a map column is not supported in memory',
};

export const ORDER_BY_LIST: RemoteReason = {
  keyword: 'order_by_type',
  reason: 'ORDER BY an array column is not supported in memory',
};

export const UNION_COLUMN_COUNT: RemoteReason = {
  keyword: 'union_column_count',
  reason: 'the arms of a UNION ALL output different numbers of columns',
};

export const UNION_COLUMN_TYPES: RemoteReason = {
  keyword: 'union_column_types',
  reason: 'the arms of a UNION ALL have column types not unified in memory',
};

export const GROUP_BY_EXPRESSION: RemoteReason = {
  keyword: 'group_by_expression',
  reason: 'GROUP BY contains an expression or type not supported in memory',
};

export const SELECT_AGGREGATE: RemoteReason = {
  keyword: 'select_aggregate',
  reason: 'SELECT contains an unsupported aggregate or an ungrouped column',
};

export const HAVING_EXPRESSION: RemoteReason = {
  keyword: 'having_expression',
  reason: 'HAVING contains an unsupported expression or an ungrouped column',
};

export const AGGREGATE_ORDER_BY_EXPRESSION: RemoteReason = {
  keyword: 'order_by_expression',
  reason: 'aggregate ORDER BY contains an unsupported expression or ordering type',
};

export const HAVING_WITHOUT_GROUPING: RemoteReason = {
  keyword: 'having_without_grouping',
  reason: 'HAVING without a grouping key or aggregate is not supported in memory',
};

export const JOIN_UNMATCHED_SEMANTICS: RemoteReason = {
  keyword: 'join_unmatched_semantics',
  reason: 'JOIN unmatched-value semantics are not known for this column type',
};

export const JOIN_ON_EXPRESSION: RemoteReason = {
  keyword: 'join_on_expression',
  reason: 'JOIN ON contains an unsupported expression',
};

export const JOIN_OUTPUT_ALIASES: RemoteReason = {
  keyword: 'join_output_aliases',
  reason: 'equal-named JOIN columns require explicit output aliases',
};

export const JOIN_KEY_TYPES: RemoteReason = {
  keyword: 'join_key_types',
  reason: 'JOIN equality keys require matching supported physical types',
};

export const JOIN_EQUALITY_KEY: RemoteReason = {
  keyword: 'join_equality_key',
  reason: 'JOIN ON requires an equality key between the two inputs',
};
