import type { TemplateInput } from '@noemata/sql/query_template_slot.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import {
  ROUTE_SEGMENT_ENCODE_SHAPE,
  ROUTE_SEGMENT_RESTORE_SHAPE,
  ROUTE_SEGMENT_RESTORES,
} from './engine/clickhouse_macro_shapes.ts';
import { macroShapeExpansion } from './macro_shape_expansion.ts';

/**
 * Prepares the fixed route-encoding calls and literals for one dialect
 * owner, from their shapes in `engine/clickhouse_macro_shapes.ts`. The
 * restores are written into the body, without a template of their own: the
 * planner recognizes the expansion when its calls and literals lie in one
 * fragment, and a composition over a restore's body would place them in
 * another fragment and its literals at positions of the statement.
 */
export function prepareRouteSegment() {
  return q.template({ source: 'expression' }, (operands, tq) =>
    ROUTE_SEGMENT_RESTORES.reduce<TemplateInput<QueryExpressionNode>>(
      (encoded, [escape, character]) =>
        macroShapeExpansion(
          ROUTE_SEGMENT_RESTORE_SHAPE,
          { source: encoded, escape: tq.string(escape), character: tq.string(character) },
          tq,
        ),
      macroShapeExpansion(ROUTE_SEGMENT_ENCODE_SHAPE, operands, tq),
    ),
  );
}
