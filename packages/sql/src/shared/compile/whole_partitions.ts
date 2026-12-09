import { NodeRead } from '../node_read.ts';
import { groupByElements, groupingExpressions } from '../group_by_elements.ts';
import type { QueryExpressionNode, QuerySelectNode } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { evaluableInTable } from './narrowing.ts';
import type { PartitionMembers } from './partition_members.ts';
import { constantOverPartitions, tableExpander, withSelectAliases } from './partition_members.ts';
import { expressionSubqueryReads } from './subquery_references.ts';
import { selectAliases } from './user_query.ts';
import type { ViewAggregateSpec, ViewSpec, ViewTableSpec } from './view_spec.ts';

/**
 * Returns a function that picks the body `select` evaluates for each promoted
 * aggregate of `table`: the aggregate's window-free body when every group of
 * `select` holds whole partitions of it, and its declared body otherwise. The
 * check runs once per partition.
 */
export function aggregateBodies(
  select: QuerySelectNode | NodeRead<QuerySelectNode> | undefined,
  table: ViewTableSpec,
  spec: ViewSpec,
  dialect: QueryParser & QueryCatalogs,
): (aggregate: ViewAggregateSpec) => QueryExpressionNode {
  const holds = new Map<PartitionMembers, boolean>();
  return (aggregate) => {
    const { wholePartitions } = aggregate;
    if (wholePartitions === undefined || select === undefined) {
      return aggregate.body;
    }
    let whole = holds.get(wholePartitions.members);
    if (whole === undefined) {
      whole = groupsHoldWholePartitions(
        NodeRead.from(select),
        table,
        spec,
        wholePartitions.members,
        dialect,
      );
      holds.set(wholePartitions.members, whole);
    }
    return whole ? wholePartitions.body : aggregate.body;
  };
}

/**
 * Whether each group formed from `table` contains either all or none of each
 * partition over `members`. This is true when the select's `WHERE` and every
 * `GROUP BY` expression are constant over the partition (see
 * `constantOverPartitions`).
 *
 * The check replaces output aliases with their expressions because ClickHouse
 * resolves a name to its alias before the table's column. The check refuses a
 * literal or parameter `GROUP BY` expression, whether written directly or
 * named by an alias, because ClickHouse reads an integer there as a select
 * item position. The check also refuses a select with a subquery because a
 * subquery that does not define the aggregate reads this level's body under
 * its own grouping.
 */
function groupsHoldWholePartitions(
  select: NodeRead<QuerySelectNode>,
  table: ViewTableSpec,
  spec: ViewSpec,
  members: PartitionMembers,
  dialect: QueryParser & QueryCatalogs,
): boolean {
  if (expressionSubqueryReads(select).length > 0) {
    return false;
  }
  const aliases = selectAliases(select);
  const expander = tableExpander(table, dialect, spec.build);
  const constant = (written: NodeRead<QueryExpressionNode>): boolean => {
    const expression = withSelectAliases(written, aliases, dialect, spec.build);
    return (
      expression !== undefined &&
      evaluableInTable(expression, table, spec, dialect) &&
      constantOverPartitions(expression, [members], dialect, expander)
    );
  };
  const positional = (written: NodeRead<QueryExpressionNode>): boolean => {
    const resolved = withSelectAliases(written, aliases, dialect, spec.build);
    const seen = (resolved === undefined ? written : NodeRead.of(resolved)).view();
    return seen.is('literal') || seen.is('param');
  };
  const where = select.optional('where');
  if (where !== undefined && !constant(where)) {
    return false;
  }
  return groupingExpressions(groupByElements(select)).every(
    (expression) => !positional(expression) && constant(expression),
  );
}
