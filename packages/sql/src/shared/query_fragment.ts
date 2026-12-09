import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { SQLPlaceholder } from './placeholders.ts';
import { dbDocument } from './sql_document.ts';

/** Runtime value for a named SQL parameter; SQL declares its type (e.g. `{name:String}`). */
export type QueryFragmentParameterValue = unknown;

export type QueryFragmentText = string;

export const queryFragmentTextSchema = ts.exact<QueryFragmentText>()(
  dbDocument.def('QueryFragmentText', ts.string()),
);

export interface QueryFragmentObject {
  sql: QueryFragmentText;
  parameters?: Record<string, QueryFragmentParameterValue>;
}

// ts.any() in additionalProperties defeats strict Equal check
export const queryFragmentObjectSchema: Definition<QueryFragmentObject> = dbDocument.def(
  'QueryFragmentObject',
  ts.object(
    {
      sql: queryFragmentTextSchema,
      parameters: ts.object({}, { additionalProperties: ts.any() }),
    },
    { required: ['sql'] },
  ),
);

/** SQL text as a string or as `{ sql, parameters }` for bound values. */
export type QueryFragment = QueryFragmentText | QueryFragmentObject;

/**
 * Statement text a renderer wrote, with its parameter values and the
 * placeholders the renderer recorded, so that binding it reads no text.
 */
export interface RenderedFragment extends QueryFragmentObject {
  /**
   * Each placeholder of `sql` in source order, with its offsets. Absent when
   * the renderer did not record them (see `RenderedQuery.placeholders`), and
   * a reader scans `sql`.
   */
  readonly placeholders?: readonly SQLPlaceholder[];
}

export const queryFragmentSchema = ts.exact<QueryFragment>()(
  dbDocument.def('QueryFragment', ts.oneOf([queryFragmentObjectSchema, queryFragmentTextSchema])),
);

/** One column name, as opposed to an expression over columns. */
export type QueryColumnIdentifierText = QueryFragmentText;

export const queryColumnIdentifierTextSchema = ts.exact<QueryColumnIdentifierText>()(
  dbDocument.def('QueryColumnIdentifierText', queryFragmentTextSchema),
);

/** A column or output alias that the dialect quotes as an identifier. */
export interface QueryIdentifierObject {
  identifier: QueryColumnIdentifierText;
}

// Closed: {@link isQueryIdentifierObject} accepts only the single key, so an
// open schema would validate a shape the builder then cannot lower.
export const queryIdentifierObjectSchema: Definition<QueryIdentifierObject> = dbDocument.def(
  'QueryIdentifierObject',
  ts.object(
    { identifier: queryColumnIdentifierTextSchema },
    { required: ['identifier'], additionalProperties: false },
  ),
);

/** A SQL expression in object form, with optional fixed parameter values. */
export const queryValueExpressionObjectSchema = dbDocument.def(
  'QueryValueExpressionObject',
  queryFragmentObjectSchema,
);

/** A dialect SQL data type, such as `Nullable(Float64)`. */
export const queryDataTypeTextSchema = dbDocument.def('QueryDataTypeText', ts.string());

/** SQL or one quoted identifier accepted in structured-query value positions. */
export type QueryValueExpression = QueryFragment | QueryIdentifierObject;

export const queryValueExpressionSchema = ts.exact<QueryValueExpression>()(
  dbDocument.def(
    'QueryValueExpression',
    ts.oneOf([
      queryValueExpressionObjectSchema,
      queryIdentifierObjectSchema,
      queryFragmentTextSchema,
    ]),
  ),
);

/** A complete SQL query (SELECT …). */
export type Query = QueryFragment;

/** A plain SQL text query (alias for `QueryFragmentText`). */
export type QueryText = QueryFragmentText;

/** A structured SQL query object with `sql` and optional `parameters` (alias for `QueryFragmentObject`). */
export type QueryObject = QueryFragmentObject;

export const querySchema = ts.exact<Query>()(dbDocument.def('Query', queryFragmentSchema));
export const queryTextSchema = ts.exact<QueryText>()(
  dbDocument.def('QueryText', queryFragmentTextSchema),
);
export const queryObjectSchema = ts.exact<QueryObject>()(
  dbDocument.def('QueryObject', queryFragmentObjectSchema),
);

export function isQueryFragmentObject(value: unknown): value is QueryFragmentObject {
  if (!value || typeof value !== 'object') {
    return false;
  }
  // `sql` must actually hold SQL, so a `{ sql: <non-string> }` is not read as a
  // fragment — the value is what tells a fragment from any other one-key object.
  if (typeof (value as QueryFragmentObject).sql !== 'string') {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 || (keys.length === 2 && keys.includes('parameters'));
}

export function isQueryFragment(value: unknown): value is QueryFragment {
  return typeof value === 'string' || isQueryFragmentObject(value);
}

/**
 * The authored `{ identifier }` form. The node IR spells a quoted name the
 * same way but also allows a `string[]` path, so the string check is what
 * keeps the two apart in the slots that accept either.
 */
export function isQueryIdentifierObject(value: unknown): value is QueryIdentifierObject {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === 'identifier' &&
    typeof (value as QueryIdentifierObject).identifier === 'string'
  );
}

export function isQueryValueExpression(value: unknown): value is QueryValueExpression {
  return isQueryFragment(value) || isQueryIdentifierObject(value);
}
