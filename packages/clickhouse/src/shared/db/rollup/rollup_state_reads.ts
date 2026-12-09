import type { ClickHouseExpression, ClickHouseNode } from '@noemata/clickhouse-sql/ast.ts';
import { isAggregateFunction } from '@noemata/clickhouse-sql/aggregate_functions.ts';
import { transform, walk } from '@noemata/clickhouse-sql/traverse.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { nondeterministicCallIn } from './nondeterministic_functions.ts';
import {
  conditionalForm,
  filteredRead,
  planAggregate,
  type RollupColumn,
} from './rollup_measure_plan.ts';
import { readNames } from './rollup_shape.ts';
import { expressionNode, expressionTree } from './rollup_sql.ts';

/** How {@link statesRead} finds stored states and the target columns a condition reads. */
export interface StoredStateLookup {
  /** The stored column that holds the state of `column`, or `undefined`. */
  stored(column: RollupColumn): string | undefined;
  /**
   * The target columns that the name `name` of a condition reads, when each
   * stored row holds one value of `name`; `undefined` for another name.
   */
  conditionColumns(name: string): readonly string[] | undefined;
}

/**
 * The read of the aggregate expression `body`, the body of the aggregate
 * scalar `name` of `table`, from stored states: each aggregate call of `body`
 * reads its own stored states, or, for a conditional call whose own states
 * the rollup does not store, the states of its form without the condition,
 * each merge filtered by the condition, which reads only names each stored
 * row holds one value of. Returns the read and the target columns it reads,
 * or `undefined` when a call has no such read, or `body` reads a name
 * outside an aggregate call.
 */
export function statesRead(
  name: string,
  body: ClickHouseExpression,
  table: ParameterizedViewRelationNode,
  lookup: StoredStateLookup,
): { read: QueryExpressionNode; columns: readonly string[] } | undefined {
  const build = table.cached;
  const reads = new Map<ClickHouseNode, ClickHouseExpression>();
  const columns = new Set<string>();
  let readable = true;
  walk(body, (node) => {
    if (!readable) {
      return false;
    }
    if ('select' in node || 'set_operation' in node || 'identifier' in node) {
      readable = false;
      return false;
    }
    if ('call' in node && node.call.over !== undefined) {
      readable = false;
      return false;
    }
    if ('call' in node && isAggregateFunction(node.call.name)) {
      const read = callRead(`${name}__${reads.size}`, node, table, lookup, columns);
      if (read === undefined) {
        readable = false;
      } else {
        reads.set(node, read);
      }
      return false;
    }
    return undefined;
  });
  if (!readable || reads.size === 0) {
    return undefined;
  }
  const read = transform(body, (node: ClickHouseNode) => reads.get(node) ?? node);
  return { read: expressionNode(build, read), columns: [...columns] };
}

/** The read of the aggregate call `call` from stored states, adding the columns it reads to `columns`. */
function callRead(
  name: string,
  call: ClickHouseExpression,
  table: ParameterizedViewRelationNode,
  lookup: StoredStateLookup,
  columns: Set<string>,
): ClickHouseExpression | undefined {
  const own = storedRead(name, call, table, lookup, columns);
  if (own !== undefined) {
    return own;
  }
  const form = conditionalForm(call);
  if (form === undefined || nondeterministicCallIn(form.condition) !== undefined) {
    return undefined;
  }
  const read: string[] = [];
  for (const conditionName of readNames(expressionNode(table.cached, form.condition))) {
    const reads = lookup.conditionColumns(conditionName);
    if (reads === undefined) {
      return undefined;
    }
    read.push(...reads);
  }
  const plain = storedRead(name, form.plain, table, lookup, columns);
  if (plain === undefined) {
    return undefined;
  }
  for (const column of read) {
    columns.add(column);
  }
  return filteredRead(plain, form.condition);
}

/** The read of `call` from its own stored states, adding their columns to `columns`. */
function storedRead(
  name: string,
  call: ClickHouseExpression,
  table: ParameterizedViewRelationNode,
  lookup: StoredStateLookup,
  columns: Set<string>,
): ClickHouseExpression | undefined {
  const planned = planAggregate(table.cached, name, call, table);
  if ('refused' in planned || planned.plan.approximated.length > 0) {
    return undefined;
  }
  const renames = new Map<string, string>();
  for (const column of planned.plan.columns) {
    const stored = lookup.stored(column);
    if (stored === undefined) {
      return undefined;
    }
    renames.set(column.name, stored);
  }
  for (const stored of renames.values()) {
    columns.add(stored);
  }
  return expressionTree(planned.plan.read(renames)[0]!.expression);
}
