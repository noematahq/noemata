import type { ResourceTable } from '../db/resources/resolve_resource_table.ts';
import type { ParameterizedViewRelationNode } from '../view/model/parameterized_view_node.ts';

/** The resource table of `table`, an instance that already binds its values, on `physical`. */
export function resourceTableOf(
  physical: string,
  table: ParameterizedViewRelationNode,
): ResourceTable {
  return { physical, viewRelation: table.viewRelation, table };
}
