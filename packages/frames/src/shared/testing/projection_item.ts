import { q } from '@noemata/sql/query_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { columnName } from '@noemata/sql/column_name.ts';
import { definitionKey } from '../db/resources/definition_keys.ts';
import type { ProjectionItem } from '../db/resources/resource_driver.ts';
import type { ResourceTable } from '../db/resources/resolve_resource_table.ts';
import { ViewMeasureScalarNode } from '../view/model/view_scalar_node.ts';

/**
 * Resolves projection items in tests without a database driver. Names that
 * are not table scalars resolve to physical columns. Scalars over a column
 * resolve to that column; other scalar expressions resolve to their
 * definition key without expanding referenced scalars.
 */
export function testProjectionItem(
  dialect: QueryDialect,
): (table: ResourceTable, item: string) => ProjectionItem {
  return (table, item) => {
    const node = dialect.parseExpressionOrRaw(q.uncached, item);
    const name = columnName(node, dialect);
    if (name === undefined) {
      return { stored: definitionKey(node, dialect) };
    }
    const scalar = table.table.scalars.get(name);
    if (scalar === undefined) {
      return { physical: name };
    }
    if (scalar instanceof ViewMeasureScalarNode) {
      return { refused: `\`${item}\` is a measure of the view table` };
    }
    const body = scalar.input.body;
    const column = columnName(body, dialect);
    return column === undefined ? { stored: definitionKey(body, dialect) } : { physical: column };
  };
}
