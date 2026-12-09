import { tableRelation } from '@noemata/sql/compile/assembly.ts';
import { tableSource, type TableSourceAnalysis } from '@noemata/sql/compile/table_source.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import { viewRelation } from '../lower_view_relation.ts';
import { ViewLevelParseError } from '../view_level_errors.ts';

/**
 * The source analysis of `table`, for the dialect it was built with: of its
 * tagged `from`, or of its physical table. A relation that reads a pending
 * declared table directly (`ViewRelationNode.pendingLevel`) is analysed as
 * its physical table, which is what its resources are installed on.
 * `ViewRelationNode.resourceSource` keeps it.
 */
export function relationSourceOf(table: ViewRelationNode): TableSourceAnalysis {
  const dialect = table.dialect.query;
  try {
    return tableSource(
      (table.relation === undefined ? undefined : viewRelation(table)) ??
        tableRelation(table.cached, table.table),
      dialect.context,
    );
  } catch (error) {
    if (!ViewLevelParseError.is(error)) {
      throw error;
    }
    return { refused: error.message };
  }
}

/**
 * Source analysis shared by resource declarations, discovery, and query
 * compilation: kept by the instance's relation table, and shared by every
 * instance of the table.
 */
export function resourceTableSource(table: ParameterizedViewRelationNode): TableSourceAnalysis {
  return table.viewRelation.fromOwner.resourceSource(relationSourceOf);
}
