import type { DetectionSource } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { ParameterizedViewNode } from '../../view/model/parameterized_view_node.ts';

const NONE: readonly string[] = Object.freeze([]);

/**
 * Names of the aggregate expression scalars, such as a `quantile` scalar, on
 * the view table that `from` names: the relation's
 * `ParameterizedViewRelationNode.aggregateScalars`. Empty when `from` is a
 * query or names a table the view does not declare.
 */
export function viewAggregateScalars(
  view: ParameterizedViewNode,
  from: DetectionSource,
): readonly string[] {
  if (typeof from !== 'string') {
    return NONE;
  }
  return view.relations.get(from)?.aggregateScalars ?? NONE;
}
