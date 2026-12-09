import { fromExternalVariant } from '@noemata/std/variant.ts';
import { ts } from '@noemata/tinyschema';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { AuthoredQueryExecutionOptions } from './query_execution_options.ts';
import {
  contextSubqueryOptionsSchema,
  timeseriesSubqueryOptionsSchema,
  createQuerySchema,
  type QueryTagInput,
  type ContextQueryOptions,
  type TimeseriesQueryOptions,
} from './query_schema.ts';
import { TAGGED_QUERY_TAGS, isTaggedWith } from './tagged_query_tags.ts';
import type { TaggedQueryTag } from './tagged_query_tags.ts';
import { unboundSubqueryOptionsSchema, type UnboundQueryOptions } from './unbound_query_schema.ts';

/** Query form for nested-query slots. Tagged queries compose as SQL subqueries; `@expr/*` forms evaluate to tables. */
export type TaggedQuery =
  | { query: QueryTagInput<Omit<ContextQueryOptions, keyof AuthoredQueryExecutionOptions>> }
  | { unbound_query: QueryTagInput<Omit<UnboundQueryOptions, keyof AuthoredQueryExecutionOptions>> }
  | { range_query: QueryTagInput<Omit<ContextQueryOptions, keyof AuthoredQueryExecutionOptions>> }
  | {
      timeseries_query: QueryTagInput<
        Omit<TimeseriesQueryOptions, keyof AuthoredQueryExecutionOptions>
      >;
    };

export type { TaggedQueryTag } from './tagged_query_tags.ts';

/**
 * Each tag name mapped to its `@expr/`-prefixed expression key. Typed as
 * `string` values because `keyof AnyQueryExpression` collapses to `never` (the
 * union's members share no key); the object literal is checked structurally.
 */
const TAG_TO_EXPR_KEY: Record<TaggedQueryTag, string> = {
  query: '@expr/query',
  unbound_query: '@expr/unbound_query',
  range_query: '@expr/range_query',
  timeseries_query: '@expr/timeseries_query',
};

/**
 * A loose structural discriminator: a single-key object whose key is one of
 * the four tag names. Used to route a value to {@link taggedQuerySchema} in a
 * block `from` slot (the strict body validation runs there), the same way
 * `expressionShape` routes `@expr/`-shaped values to the expression schema.
 */
export const taggedQueryShape = ts.exact<unknown>()(
  blocksDocument.def(
    'TaggedQueryShape',
    ts.raw<unknown>({
      type: 'object',
      minProperties: 1,
      maxProperties: 1,
      propertyNames: {
        type: 'string',
        pattern: `^(${TAGGED_QUERY_TAGS.join('|')})$`,
      },
    }),
  ),
);

export const taggedQuerySchema = ts.exact<TaggedQuery>()(
  blocksDocument.def(
    'TaggedQuery',
    ts.taggedUnion([
      ts.robject(
        { query: ts.lazy(() => createQuerySchema(contextSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
      ts.robject(
        { unbound_query: ts.lazy(() => createQuerySchema(unboundSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
      ts.robject(
        { range_query: ts.lazy(() => createQuerySchema(contextSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
      ts.robject(
        { timeseries_query: ts.lazy(() => createQuerySchema(timeseriesSubqueryOptionsSchema)) },
        { additionalProperties: false },
      ),
    ]),
  ),
);

/** Whether `value` is a {@link TaggedQuery} — a single-key object tagged with a bare query name. */
export function isTaggedQuery(value: unknown): value is TaggedQuery {
  return isTaggedWith(value, TAGGED_QUERY_TAGS);
}

/**
 * Normalise a {@link TaggedQuery} to its `@expr/`-prefixed
 * {@link AnyQueryExpression}. The two forms share bodies, so the whole
 * compile pipeline stays keyed on `@expr/…`; only the two slot boundaries
 * that decide sub-query-vs-external-table need to know a slot was tagged.
 */
export function taggedToQueryExpr(tagged: TaggedQuery): AnyQueryExpression {
  const { type, value } = fromExternalVariant(tagged);
  return { [TAG_TO_EXPR_KEY[type]]: value } as AnyQueryExpression;
}
