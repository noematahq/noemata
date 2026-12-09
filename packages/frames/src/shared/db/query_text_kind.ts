import type { Schema } from '@noemata/tinyschema';
import { sqlPositionAtPath } from '@noemata/sql/sql_position_schema.ts';

/** The SQL embedding used to complete an authored fragment. */
export type QueryTextKind = 'where' | 'scalar' | 'column' | 'table' | 'statement';

/** Resolves editor completion from the same SQL position declarations used by preparation. */
export function queryTextKindAtPath(
  schema: Schema,
  path: ReadonlyArray<string | number>,
  value: unknown,
): QueryTextKind | undefined {
  switch (sqlPositionAtPath(schema, path, value)) {
    case 'predicate':
      return 'where';
    case 'expression':
    case 'select_item':
    case 'group_by':
    case 'order_by':
    case 'row_count':
      return 'scalar';
    case 'identifier':
      return 'column';
    case 'relation':
      return 'table';
    case 'statement':
      return 'statement';
    default:
      return undefined;
  }
}
