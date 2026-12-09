import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import { q } from '@noemata/sql/query_node.ts';
import { definitionKey } from '../db/resources/definition_keys.ts';
import type { ResourceNode } from '../db/resources/resource_node.ts';

/**
 * The definition key of the expression a `column` declaration writes, parsed
 * in the dialect of its view table, as a test driver's `columnKey`. Unlike a
 * database driver's key, it does not expand the view table's scalars.
 */
export function testColumnKey(declaration: ResourceNode): string | null {
  const { resource } = declaration.entry;
  if (!('column' in resource)) {
    return null;
  }
  const dialect = declaration.viewRelation.dialect.query;
  return definitionKey(
    dialect.parseExpressionOrRaw(q.uncached, resource.column.expression),
    dialect,
  );
}

/**
 * Whether the test driver treats `column` as readable for `installed`:
 * listed columns are readable, and an empty list leaves availability unknown.
 */
export function testReadsColumn({ physicalColumns }: InstalledResources, column: string): boolean {
  return physicalColumns.size === 0 || physicalColumns.has(column);
}
