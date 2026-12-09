import { NodeRead } from './node_read.ts';
import type { QueryQueryExpressionNode } from './query_node.ts';
import { q } from './query_node.ts';
import { SELECT_STAR } from './query_literals.ts';

/**
 * `arm` as a set-operation arm whose `WITH` is scoped to itself. ClickHouse
 * applies the `WITH` of a set operation's first arm to the arms after it, so
 * an arm that carries one becomes the relation of a `SELECT *`. An arm without
 * a `WITH` is returned as is. An invocation reads as its prepared body.
 */
export function isolatedSetOperationArm(arm: QueryQueryExpressionNode): QueryQueryExpressionNode {
  const read = NodeRead.of(arm);
  const withClause =
    read.is('select') || read.is('set_operation') ? read.node.body.with : undefined;
  return withClause === undefined ? arm : q.uncached.select({ items: [SELECT_STAR], from: arm });
}
