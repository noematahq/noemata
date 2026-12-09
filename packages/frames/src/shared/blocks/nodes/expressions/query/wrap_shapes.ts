import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { AnyQueryInputValue } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { QueryDefinitionNode, type QueryShape } from './query_definition_node.ts';

/**
 * The expression a shape definition holds where the queries that bind its
 * lowerings hold an `@expr/*` relation or value. A shape definition is a
 * `QueryDefinitionNode` in a module constant, whose skeleton is the skeleton
 * of every query its module builds over it.
 */
export const SHAPE_VALUE: Expression = expr('@expr/literal', null);

/**
 * A table's projection over the expression of its relation, the `from` of
 * every wrap a table builds over a relation that is an expression.
 */
export const PROJECTION_SHAPE = { unbound_query: { from: SHAPE_VALUE, select: SHAPE_VALUE } };

/**
 * The shape definition of the `@expr/unbound_query` over `input`, as the
 * origin of each query that a module builds over it. A module holds the
 * result in a constant and passes `q.cached`, so a run allocates nothing to
 * name its shape.
 */
export function unboundQueryShape(cached: CachedQuery, input: AnyQueryInputValue): QueryShape {
  return {
    shape: new QueryDefinitionNode('@expr/unbound_query', { '@expr/unbound_query': input }, cached),
  };
}
