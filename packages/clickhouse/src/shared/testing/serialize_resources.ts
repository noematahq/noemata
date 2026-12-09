import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';

function sql(expression: QueryExpressionNode): string {
  return clickhouseDialect.render(expression).sql;
}

function byName<T extends { name: string }>(left: T, right: T): number {
  return left.name.localeCompare(right.name);
}

/** Converts discovered resources to sorted plain objects with SQL expressions. */
export function serializeResources(resources: InstalledResources) {
  return {
    columns: Object.fromEntries(
      [...resources.columns.values()].sort(byName).map((column) => [
        column.name,
        {
          expression: sql(column.expression),
          type: column.type,
          exact: column.exact,
          substitutable: column.substitutable,
        },
      ]),
    ),
    indexes: Object.fromEntries(
      [...resources.indexes]
        .sort(byName)
        .map((index) => [index.name, { expression: sql(index.expression), type: index.type }]),
    ),
    projections: Object.fromEntries(
      [...resources.projections].sort(byName).map((projection) => [
        projection.name,
        {
          columns: projection.columns === 'all' ? 'all' : [...projection.columns].sort(),
          order_by: projection.orderBy.map(sql),
        },
      ]),
    ),
    rollups: resources.rollups.length,
    unnarrowable: [...resources.unnarrowable].sort(),
    physicalColumns: [...resources.physicalColumns].sort(),
  };
}
