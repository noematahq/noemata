import { list, utf8 } from '@uwdata/flechette';
import type { Table } from '@noemata/table/table.ts';
import { rowsTable, type CatalogColumnType } from '../../../../catalog/catalog_kind.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';

/** One row of `@expr/from_view_tables`; the queries documentation describes each column. */
interface ViewTableRow {
  Table: string;
  Kind: 'table' | 'timeseries';
  Scalars: readonly string[];
}

const VIEW_TABLE_COLUMNS: { [K in keyof ViewTableRow]-?: CatalogColumnType } = {
  Table: utf8(),
  Kind: utf8(),
  Scalars: list(utf8()),
};

/** Returns one row per table of `view`, in the view's table order. */
export function viewTablesTable(view: ParameterizedViewNode): Table {
  const rows: ViewTableRow[] = [];
  for (const [alias, relation] of view.relations) {
    const { viewRelation } = relation;
    rows.push({
      Table: alias,
      Kind: viewRelation.timeseries === undefined ? 'table' : 'timeseries',
      Scalars: [...relation.scalars.keys()],
    });
  }
  return rowsTable(VIEW_TABLE_COLUMNS, rows);
}
