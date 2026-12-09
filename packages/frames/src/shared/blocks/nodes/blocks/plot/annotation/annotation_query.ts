import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ExpressionStructuredSelect } from '@noemata/frames-schema/blocks/nodes/expressions/query/expression_structured_query.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { toDataTableExpression } from '../../../expressions/data_table/data_table_compiler.ts';
import type {
  ResolvedPlotAnnotation,
  ResolvedPlotAnnotationColor,
  ResolvedPlotAnnotationCommon,
} from './annotation_resolve.ts';

/**
 * Build the data-source expression for one annotation, or `undefined` when it
 * reads no data.
 *
 * The annotation reads no data when its `from` is absent, or when `from` is
 * present but no channel names a column (a fixed threshold, a single labelled
 * point authored inline). In those cases the lowering renders the annotation
 * from its resolved literals against a single-row constant table.
 *
 * When `from` is present and any channel is a column, the annotation names a
 * table it reads through: view-table sources build a `@expr/query` that
 * SELECTs the columns the annotation binds, resolved-table sources shape the
 * table with `where` / `order_by` / `limit`. Annotations do not group or
 * aggregate — every referenced column is a passthrough, so no `group_by`
 * clause is emitted.
 */
export function buildAnnotationQuery(
  annotation: ResolvedPlotAnnotation,
  { isViewTable }: { isViewTable: (tableName: string) => boolean },
): Expression | undefined {
  const { value } = fromExternalVariant(annotation) as unknown as {
    type: string;
    value: ResolvedPlotAnnotationCommon & Record<string, unknown>;
  };
  const { from, where, order_by: orderBy, limit } = value;
  if (from === undefined) {
    return undefined;
  }

  const columns = collectAnnotationColumns(annotation);
  const hasShaping = where !== undefined || orderBy !== undefined || limit !== undefined;
  if (columns.length === 0 && !hasShaping) {
    return undefined;
  }

  if (typeof from === 'string' && isViewTable(from) && columns.length > 0) {
    const body: ExpressionStructuredSelect = {
      from,
      select: columns.length === 1 ? columns[0]! : columns,
    };
    applyShaping(body, { where, orderBy, limit });
    return expr('@expr/query', body);
  }

  if (!hasShaping) {
    return toDataTableExpression(from);
  }
  const fromSource = typeof from === 'string' ? from : toDataTableExpression(from);
  const body: ExpressionStructuredSelect = { from: fromSource };
  applyShaping(body, { where, orderBy, limit });
  return expr('@expr/query', body);
}

/** The distinct column references the annotation reads from its source. */
function collectAnnotationColumns(annotation: ResolvedPlotAnnotation): string[] {
  const { type, value } = fromExternalVariant(annotation) as unknown as {
    type: 'point' | 'range' | 'threshold';
    value: ResolvedPlotAnnotationCommon & Record<string, unknown>;
  };
  const columns = new Set<string>();
  const addSpec = (spec: unknown): void => {
    if (typeof spec === 'string') {
      columns.add(spec);
    }
  };
  const addColor = (color: ResolvedPlotAnnotationColor | undefined): void => {
    if (color === undefined) {
      return;
    }
    if (typeof color === 'object' && color !== null && 'severity' in color) {
      addSpec(color.severity);
      return;
    }
    addSpec(color);
  };

  addColor(value.color);
  addSpec(value.label);
  addSpec(value.detail);
  if (type === 'point') {
    addSpec(value.x);
    addSpec(value.line);
  } else if (type === 'range') {
    addSpec(value.x1);
    addSpec(value.x2);
  } else {
    addSpec(value.line);
  }
  // Threshold's `at` is a resolved ValueComparator of numbers — no column
  // references there.
  return [...columns];
}

interface ShapingClauses {
  where?: ResolvedPlotAnnotationCommon['where'];
  orderBy?: ResolvedPlotAnnotationCommon['order_by'];
  limit?: ResolvedPlotAnnotationCommon['limit'];
}

function applyShaping(body: ExpressionStructuredSelect, shaping: ShapingClauses): void {
  if (shaping.where !== undefined) {
    body.where = shaping.where;
  }
  if (shaping.orderBy !== undefined) {
    body.order_by = shaping.orderBy;
  }
  if (shaping.limit !== undefined) {
    body.limit = shaping.limit;
  }
}
