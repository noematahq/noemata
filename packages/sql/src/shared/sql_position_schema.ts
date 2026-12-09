import { definitionChainAtValue, resolveSchemaAtPath, type Schema } from '@noemata/tinyschema';
import {
  queryColumnIdentifierTextSchema,
  queryDataTypeTextSchema,
  queryObjectSchema,
  querySchema,
  queryTextSchema,
  queryValueExpressionObjectSchema,
  queryValueExpressionSchema,
} from './query_fragment.ts';
import {
  queryGroupByExpressionSchema,
  queryLimitClauseSchema,
  queryOrderByExpressionSchema,
  queryResultColumnSchema,
  querySelectValueSchema,
  queryTableExpressionSchema,
  queryTableExpressionTextSchema,
  queryValueExpressionTextSchema,
  queryWhereExpressionSchema,
  queryWhereExpressionTextSchema,
} from './structured_query.ts';
type SQLPosition =
  | 'statement'
  | 'expression'
  | 'predicate'
  | 'relation'
  | 'select_item'
  | 'group_by'
  | 'order_by'
  | 'row_count';

/** A source's SQL position, including names and data types that do not use expression parsing. */
export type AuthoredSQLPosition = SQLPosition | 'identifier' | 'data_type';

const POSITIONS = new Map<Schema, AuthoredSQLPosition>([
  [querySchema, 'statement'],
  [queryTextSchema, 'statement'],
  [queryObjectSchema, 'statement'],
  [queryValueExpressionSchema, 'expression'],
  [queryValueExpressionObjectSchema, 'expression'],
  [queryValueExpressionTextSchema, 'expression'],
  [queryColumnIdentifierTextSchema, 'identifier'],
  [queryDataTypeTextSchema, 'data_type'],
  [queryWhereExpressionSchema, 'predicate'],
  [queryWhereExpressionTextSchema, 'predicate'],
  [queryTableExpressionSchema, 'relation'],
  [queryTableExpressionTextSchema, 'relation'],
  [queryResultColumnSchema, 'select_item'],
  [querySelectValueSchema, 'select_item'],
  [queryGroupByExpressionSchema, 'group_by'],
  [queryOrderByExpressionSchema, 'order_by'],
  [queryLimitClauseSchema, 'row_count'],
]);

/** Returns the SQL role declared by this definition itself. */
export function sqlPositionOfDefinition(schema: Schema): AuthoredSQLPosition | undefined {
  return POSITIONS.get(schema);
}

/** Resolves the most specific SQL definition at this value, without validating or parsing it. */
export function sqlPositionAtValue(
  schema: Schema,
  value: unknown,
): AuthoredSQLPosition | undefined {
  for (const definition of definitionChainAtValue(schema, value)) {
    const position = sqlPositionOfDefinition(definition);
    if (position !== undefined) {
      return position;
    }
  }
  return undefined;
}

/** Resolves a field's SQL role; a fragment's `sql` field inherits its containing fragment's role. */
export function sqlPositionAtPath(
  schema: Schema,
  path: readonly (string | number)[],
  value: unknown,
): AuthoredSQLPosition | undefined {
  let current: Schema | undefined = schema;
  let parent: AuthoredSQLPosition | undefined;
  for (const segment of path) {
    if (current === undefined) {
      return undefined;
    }
    parent = segment === 'sql' ? sqlPositionAtValue(current, value) : undefined;
    current = resolveSchemaAtPath(current, [segment], value);
    value =
      value !== null && typeof value === 'object'
        ? (value as Record<string, unknown>)[segment]
        : undefined;
  }
  return (
    parent ??
    (current === undefined
      ? undefined
      : sqlPositionAtValue(current, value === undefined ? '' : value))
  );
}
