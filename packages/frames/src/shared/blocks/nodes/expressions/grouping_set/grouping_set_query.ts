import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ExprGroupingSetInput,
  ExprGroupingSetProps,
} from '@noemata/frames-schema/blocks/nodes/expressions/grouping_set/grouping_set_schema.ts';
import type { ExprUnboundQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/query/unbound_query_schema.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { Table } from '@noemata/table/table.ts';
import { GroupingLabelMissingError } from './grouping_set_errors.ts';

/** The label column `@expr/grouping_set` reads when its `grouping` option is unset. */
export const GROUPING_LABEL_COLUMN = 'grouping';

/**
 * The source table, after checking that it has the `label` column. Only the
 * schema is read, so the check costs nothing per row.
 */
export function requireGroupingLabel(table: Table, label: string): Table {
  if (!table.hasColumn(label)) {
    throw new GroupingLabelMissingError(label, table.names);
  }
  return table;
}

/**
 * The predicate that keeps one set's rows: `<label> = '<set>'`. The label is
 * text on both the map and the positional form, so `set` is compared as text.
 * A NULL label matches no set.
 */
export function groupingSetPredicate(label: string, set: string): QueryExpressionNode {
  return q.uncached.binary(q.uncached.ident(label), { equal: {} }, q.uncached.string(set));
}

/** The context key the source table is bound under; the query reads it as its innermost `from` table. */
export const GROUPING_SET_SOURCE = '__grouping_set';

/**
 * The input of the `@expr/unbound_query` that reads one set of a grouping set:
 * the input's query body over an inner level that selects the set's rows.
 */
export function groupingSetQueryInput(input: ExprGroupingSetInput): ExprUnboundQueryInput {
  const { props } = normalizeOperableExpressionInput<ExprGroupingSetProps>(input);
  const { set, grouping = GROUPING_LABEL_COLUMN, ...body } = props;
  return {
    ...body,
    from: {
      unbound_query: {
        from: GROUPING_SET_SOURCE,
        where: groupingSetPredicate(grouping, String(set)),
      },
    },
  };
}
