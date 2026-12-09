import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  QueryColumnIdentifierText,
  QueryValueExpression,
} from '@noemata/sql/query_fragment.ts';
import { queryValueExpressionSchema } from '@noemata/sql/query_fragment.ts';
import type { DynamicStructuredSelect, QueryTableFunction } from '@noemata/sql/structured_query.ts';
import { queryTableFunctionSchema } from '@noemata/sql/structured_query.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionShape } from '../../expressible.ts';
import { expressionSchema, type Expression } from '../index.ts';
import { expressionQueryClauses } from '../query/expression_structured_query.ts';
import { contextSubqueryOptionsSchema, createQuerySchema } from '../query/query_schema.ts';
import type { TaggedQuery } from '../query/tagged_query.ts';
import { unboundSubqueryOptionsSchema } from '../query/unbound_query_schema.ts';

/** The select level whose clauses supply the `select` and `sort` bodies. */
type ExpressionSelect = DynamicStructuredSelect<TaggedQuery | Expression, Expression>;

/** An argument of an `@expr/struct/query` table function call. */
export type ExprStructQueryArgument = QueryValueExpression | QueryTableFunction | Expression;

/**
 * Input for `@expr/struct/query`: one structured query part, keyed by its kind.
 * Expressions may occupy the value positions described below. The output
 * replaces those expressions with their resolved values:
 *
 * - `expression`: a value expression (SQL text, `{ sql, parameters }`, or
 *   `{ identifier }`), or an expression that resolves to one.
 * - `identifier`: a column or table name; the output is `{ identifier }`.
 * - `table_function`: a call whose `name` and each argument may be an
 *   expression; the output is `{ table_function }`.
 * - `query` and `unbound_query`: a query level; the output keeps the kind key.
 * - `select`: a `select` clause.
 * - `sort`: an `order_by` clause.
 *
 * @example
 * ```json
 * {
 *   "@expr/struct/query": {
 *     "table_function": {
 *       "name": "clusterAllReplicas",
 *       "arguments": ["_cluster_name", { "@expr/get_context": "source" }]
 *     }
 *   }
 * }
 * ```
 */
export type ExprStructQueryInput =
  | { expression: QueryValueExpression | Expression }
  | { identifier: QueryColumnIdentifierText | Expression }
  | { table_function: { name: string | Expression; arguments: ExprStructQueryArgument[] } }
  | { query: Extract<TaggedQuery, { query: unknown }>['query'] }
  | { unbound_query: Extract<TaggedQuery, { unbound_query: unknown }>['unbound_query'] }
  | { select: ExprStructQuerySelect }
  | { sort: ExprStructQuerySort };

/** The body of the `select` kind: a `select` clause. */
type ExprStructQuerySelect = NonNullable<ExpressionSelect['select']>;

/** The body of the `sort` kind: an `order_by` clause. */
type ExprStructQuerySort = NonNullable<ExpressionSelect['order_by']>;

export type ExprStructQuery = {
  '@expr/struct/query': ExprStructQueryInput;
};

/** A literal value or an expression that resolves to that value. */
function expressible<T>(literal: Schema<T>): Schema<T | Expression> {
  return ts.ifThenElse(
    ts.lazy(() => expressionShape),
    ts.lazy(() => expressionSchema),
    literal,
  );
}

const exprStructQueryInputSchema = ts.exact<ExprStructQueryInput>()(
  blocksDocument.def(
    'ExprStructQueryInput',
    ts.taggedUnion([
      ts.robject(
        { expression: expressible(queryValueExpressionSchema) },
        { additionalProperties: false },
      ),
      ts.robject({ identifier: expressible(ts.string()) }, { additionalProperties: false }),
      ts.robject(
        {
          table_function: ts.object(
            {
              name: expressible(
                ts.string({
                  pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
                  description: 'The table function name, such as `merge` or `clusterAllReplicas`.',
                }),
              ),
              arguments: ts.array(
                expressible(ts.oneOf([queryValueExpressionSchema, queryTableFunctionSchema])),
                {
                  description:
                    "The arguments: value expressions, such as `system.query_log` or `'^query_log$'`, nested calls, or expressions that resolve to either.",
                },
              ),
            },
            { required: ['name', 'arguments'], additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      ts.robject(
        { query: ts.lazy(() => createQuerySchema(contextSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
      ts.robject(
        { unbound_query: ts.lazy(() => createQuerySchema(unboundSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
      ts.robject(
        { select: ts.lazy((): Schema<ExprStructQuerySelect> => expressionQueryClauses.select) },
        { additionalProperties: false },
      ),
      ts.robject(
        { sort: ts.lazy((): Schema<ExprStructQuerySort> => expressionQueryClauses.orderBy) },
        { additionalProperties: false },
      ),
    ]),
  ),
);

export const exprStructQuerySchema = ts.exact<ExprStructQuery>()(
  blocksDocument.def(
    'ExprStructQuery',
    ts.robject({
      '@expr/struct/query': exprStructQueryInputSchema,
    }),
  ),
);
