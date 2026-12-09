import type { QueryValueExpression } from './query_fragment.ts';
import { isQueryIdentifierObject } from './query_fragment.ts';
import type { QueryExpressionNode } from './query_node.ts';
import type { DynamicQueryGroupByClause, DynamicQuerySelectClause } from './structured_query.ts';
import { isQueryGroupingSetsClause, queryGroupingSetsEntries } from './structured_query.ts';
import { selectCoverage } from './select_coverage.ts';
import { isValueExpressionEqual } from './is_fragment_equal.ts';
import { groupingSetsDimensionUnion } from './structured_query_to_node.ts';

/** Structured query clauses accepted by {@link prependMissingGroupByDimensions}. */
interface StructuredQueryClauses {
  select?: DynamicQuerySelectClause<never, QueryExpressionNode>;
  group_by?: DynamicQueryGroupByClause<never, QueryExpressionNode>;
}

/** A union level, which has no `select` or `group_by` of its own. */
interface StructuredUnionLevel {
  union_all: unknown[];
}

/**
 * Prepends missing identifier dimensions from `group_by` to the SELECT list.
 * A union level is returned as is.
 */
export function prependMissingGroupByDimensions<
  Q extends StructuredQueryClauses | StructuredUnionLevel,
>(query: Q): Q {
  if ('union_all' in query || query.group_by === undefined || query.select === undefined) {
    return query;
  }
  // Project the union of dimensions across the grouping sets.
  const flat = isQueryGroupingSetsClause(query.group_by)
    ? unionSetsDimensions(query.group_by)
    : Array.isArray(query.group_by)
      ? query.group_by
      : [query.group_by];
  // SQL fragments and pre-built nodes need an explicit SELECT item.
  const dimensions = flat.filter(
    (dimension) => typeof dimension === 'string' || isQueryIdentifierObject(dimension),
  );
  if (dimensions.length === 0) {
    return query;
  }

  const items = Array.isArray(query.select) ? query.select : [query.select];
  const { covered, hasStar } = selectCoverage(items);
  if (hasStar) {
    return query;
  }

  const missing: QueryValueExpression[] = [];
  for (const dimension of dimensions) {
    if (covered.some((expression) => isValueExpressionEqual(expression, dimension))) {
      continue;
    }
    missing.push(dimension);
    // Prepending it projects it, so a dimension repeated in `group_by` is
    // covered from here on.
    covered.push(dimension);
  }
  if (missing.length === 0) {
    return query;
  }

  return { ...query, select: [...missing, ...items] } as Q;
}

/** Returns the dimensions of a `grouping_sets` clause in first-seen order. */
function unionSetsDimensions(
  clause: NonNullable<StructuredQueryClauses['group_by']>,
): Array<QueryValueExpression | QueryExpressionNode> {
  if (!isQueryGroupingSetsClause<QueryValueExpression | QueryExpressionNode>(clause)) {
    return [];
  }
  return groupingSetsDimensionUnion<QueryExpressionNode>(queryGroupingSetsEntries(clause)).union;
}
