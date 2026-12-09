import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { ResourceContext } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import {
  describeExpressionTypes,
  type CatalogRead,
  type TableColumnType,
} from './clickhouse_discover.ts';
import { storedColumnType, untypedStoredColumns } from './clickhouse_resource_plan.ts';
import { ResourceColumnTypeError } from './resources/resource_install_errors.ts';

/**
 * Returns `declared` with types inferred for untyped stored columns. Runs one
 * `DESCRIBE` per table on each expression expanded through its view table in
 * `context`. `table` is the physical table, or the columns a table has once
 * the steps of its `table` entry ran, for a table those steps create or add
 * a column to. Throws {@link ResourceColumnTypeError} if ClickHouse returns
 * no type for an expression.
 */
export async function typedDeclarations(
  table: string | readonly TableColumnType[],
  declared: readonly DeclaredResource[],
  read: CatalogRead,
  context: ResourceContext,
): Promise<DeclaredResource[]> {
  const untyped = untypedStoredColumns(declared, context).map(({ declaration, stored }) => ({
    name: declaration.name,
    expression: clickhouseDialect.render(stored).sql,
    stored,
  }));
  if (untyped.length === 0) {
    return [...declared];
  }
  const described = await describeExpressionTypes(
    table,
    untyped.map(({ stored }) => stored),
    read,
  );
  const types = new Map(
    untyped.map(({ name, expression }, i) => {
      const type = described[i]!;
      if (type === '') {
        throw new ResourceColumnTypeError(
          name,
          typeof table === 'string' ? table : 'the declared table',
          expression,
        );
      }
      return [name, storedColumnType(expression, type)];
    }),
  );
  return declared.map((declaration) => {
    const type = types.get(declaration.name);
    return type === undefined || !('column' in declaration.resource)
      ? declaration
      : { ...declaration, resource: { column: { ...declaration.resource.column, type } } };
  });
}
