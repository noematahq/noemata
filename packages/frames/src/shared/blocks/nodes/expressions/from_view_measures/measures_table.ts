import { bool, list, utf8 } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Format } from '@noemata/format/format.ts';
import { expressionText } from '@noemata/sql/expression_text.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import { viewMeasureOf } from '@noemata/frames-schema/view/measure/measure_node.ts';
import type { Table } from '@noemata/table/table.ts';
import { rowsTable, type CatalogColumnType } from '../../../../catalog/catalog_kind.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { ViewMeasureScalarNode } from '../../../../view/model/view_scalar_node.ts';

/** One row of `@expr/from_view_measures`; the queries documentation describes each column. */
interface MeasureRow {
  Table: string;
  DeclaredIn: string;
  Name: string;
  Title: string;
  Kind: string;
  Format: Format | null;
  Identity: string[];
  Readable: boolean;
}

const MEASURE_COLUMNS: { [K in keyof MeasureRow]-?: CatalogColumnType } = {
  Table: utf8(),
  DeclaredIn: utf8(),
  Name: utf8(),
  Title: utf8(),
  Kind: utf8(),
  Format: 'json',
  Identity: list(utf8()),
  Readable: bool(),
};

/**
 * Returns one row per measure in the lowered `view`, ordered by table and
 * declaration. A measure is readable when its lowered table has a scalar
 * with the measure's name. `renderer` converts identity expressions to text.
 */
export function measuresTable(view: ParameterizedViewNode, renderer: QueryRenderer): Table {
  const rows: MeasureRow[] = [];
  for (const [alias, relation] of view.relations) {
    const { viewRelation } = relation;
    let identity: string[] | undefined;
    for (const [name, definition] of viewRelation.scalars) {
      if (!(definition instanceof ViewMeasureScalarNode)) {
        continue;
      }
      identity ??= (viewRelation.timeseries?.identity ?? []).map((node) =>
        expressionText(node, renderer),
      );
      rows.push({
        Table: alias,
        DeclaredIn: declaringTable(view, alias, name),
        Name: name,
        Title: definition.title,
        Kind: fromExternalVariant(viewMeasureOf(definition.measure)).type,
        Format: definition.format ?? null,
        Identity: identity,
        Readable: relation.scalars.has(name),
      });
    }
  }
  return rowsTable(MEASURE_COLUMNS, rows);
}

/**
 * The farthest proven ancestor of `alias` ({@link ParameterizedViewNode.ancestors})
 * that has the measure `name`, or `alias` when no ancestor has it.
 */
function declaringTable(view: ParameterizedViewNode, alias: string, name: string): string {
  const ancestors = view.ancestors.get(alias) ?? [];
  return (
    ancestors.findLast((ancestor) =>
      view.relations.get(ancestor)?.viewRelation.scalars.has(name),
    ) ?? alias
  );
}
