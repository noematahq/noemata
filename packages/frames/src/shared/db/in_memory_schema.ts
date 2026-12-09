import type { InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';

/**
 * Describe every bound table for the in-memory planner. Each entry is the
 * table's own memoized {@link Table.getSchema} descriptor, so successive
 * plans over the same table share one build.
 */
export function inMemorySchemas(tables: ReadonlyMap<string, Table>): Map<string, InMemorySchema> {
  const schemas = new Map<string, InMemorySchema>();
  for (const [name, table] of tables) {
    schemas.set(name, table.getSchema());
  }
  return schemas;
}
