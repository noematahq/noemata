import { q } from '@noemata/sql/query_node.ts';
import type {
  NamedRollupVariant,
  RollupField,
  RollupVariantResource,
} from '@noemata/db/resources/db_resource.ts';
import {
  type ViewScalarNode,
  ViewExpressionScalarNode,
} from '../../view/model/view_scalar_node.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';

/** Returns the field names, including names defined by `as` entries, in list order. */
export function rollupFieldNames(fields: readonly RollupField[]): string[] {
  return fields.flatMap((field) => (typeof field === 'string' ? [field] : Object.keys(field.as)));
}

/** Returns the scalars defined by a rollup's dimensions and measures. */
function rollupScalars(rollup: {
  dimensions: readonly RollupField[];
  measures: readonly RollupField[];
}): Map<string, string> {
  const scalars = new Map<string, string>();
  for (const field of [...rollup.dimensions, ...rollup.measures]) {
    if (typeof field !== 'string') {
      for (const [name, expression] of Object.entries(field.as)) {
        scalars.set(name, expression);
      }
    }
  }
  return scalars;
}

/** Returns `table` with the scalars defined by `rollup` added to its scalars. */
export function withRollupScalars(
  table: ParameterizedViewRelationNode,
  rollup: { dimensions: readonly RollupField[]; measures: readonly RollupField[] },
): ParameterizedViewRelationNode {
  const defined = rollupScalars(rollup);
  if (defined.size === 0) {
    return table;
  }
  const added = new Map<string, ViewScalarNode>();
  for (const [name, expression] of defined) {
    added.set(
      name,
      new ViewExpressionScalarNode(
        { title: name, expression: q.uncached.syntax.expression(expression) },
        table.viewRelation.dialect.query,
      ),
    );
  }
  return table.extend(added);
}

/** Returns the rollup with its dimensions and measures as field names. */
export function namedRollupVariant(rollup: RollupVariantResource): NamedRollupVariant {
  return {
    ...rollup,
    dimensions: rollupFieldNames(rollup.dimensions),
    measures: rollupFieldNames(rollup.measures),
  };
}
