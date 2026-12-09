import type {
  DynamicStructuredQuery,
  DynamicStructuredSelect,
  QueryTableExpressionText,
  QueryTableFunction,
} from '@noemata/sql/structured_query.ts';
import {
  createStructuredQuerySchema,
  queryTableExpressionTextSchema,
  queryTableFunctionSchema,
} from '@noemata/sql/structured_query.ts';
import type { QueryText } from '@noemata/sql/query_fragment.ts';
import { queryTextSchema } from '@noemata/sql/query_fragment.ts';
import type { TimerangeTransform } from '@noemata/std/timerange/timerange_types.ts';
import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { queryTimerangeTransformSchema } from '../blocks/nodes/expressions/query/query_schema.ts';
import { isTaggedWith } from '../blocks/nodes/expressions/query/tagged_query_tags.ts';
import { framesDocument } from '../schema_documents.ts';

/**
 * The options a query level in a view table's `from` may carry beside its
 * clauses: a `timerange.transform` that shifts or expands the window the level
 * resolves against. A level has no `resolution`: the query reading the view
 * chooses the bucket width.
 */
export interface ViewLevelOptions {
  timerange?: { transform: TimerangeTransform };
}

/** A structured query level in a view table's `from`; its nested `from` slots are tagged levels. */
export type ViewLevelQuery = DynamicStructuredQuery<ViewTaggedQuery> & ViewLevelOptions;

/** The select level of {@link ViewLevelQuery}, for code that composes one around a root `from`. */
export type ViewLevelSelect = DynamicStructuredSelect<ViewTaggedQuery> & ViewLevelOptions;

/** What a level tag holds: SQL text, or a structured query with the level's options. */
export type ViewLevelBody = QueryText | ViewLevelQuery;

/**
 * A query level in a view table's `from`, tagged the way a nested `from` of
 * `@expr/query` is. `query` resolves against the window of the query reading
 * the view, so `_time_start` and `_time_end` inside it carry that window.
 * `unbound_query` resolves against no window: those scalars are the far-future
 * instants inside it. `range_query` and `timeseries_query` pick a bucket width
 * per level, which the view has no say in, so they are not accepted here.
 */
export type ViewTaggedQuery = { query: ViewLevelBody } | { unbound_query: ViewLevelBody };

/**
 * A table's `from`: a table name resolved alias-first, a table function call
 * as text or `{ table_function }`, or a tagged query level.
 */
export type ViewTableFrom = QueryTableExpressionText | QueryTableFunction | ViewTaggedQuery;

export const viewLevelOptionsSchema = ts.exact<ViewLevelOptions>()(
  ts.object(
    {
      timerange: ts.object(
        { transform: queryTimerangeTransformSchema },
        { required: ['transform'], additionalProperties: false },
      ),
    },
    {},
  ),
);

export const viewLevelBodySchema: Schema<ViewLevelBody> = ts.exact<ViewLevelBody>()(
  framesDocument.def(
    'ViewLevelBody',
    ts.oneOf([
      queryTextSchema,
      ts.allOf(
        [
          createStructuredQuerySchema(
            ts.lazy((): Schema<ViewTaggedQuery> => viewTaggedQuerySchema),
          ),
          viewLevelOptionsSchema,
        ],
        { unevaluatedProperties: false },
      ),
    ]),
  ),
);

const viewTaggedQuerySchema: Schema<ViewTaggedQuery> = ts.exact<ViewTaggedQuery>()(
  framesDocument.def(
    'ViewTaggedQuery',
    ts.taggedUnion([
      ts.robject({ query: viewLevelBodySchema }, { additionalProperties: false }),
      ts.robject({ unbound_query: viewLevelBodySchema }, { additionalProperties: false }),
    ]),
  ),
);

export const viewTableFromSchema = ts.exact<ViewTableFrom>()(
  framesDocument.def(
    'ViewTableFrom',
    ts.oneOf([queryTableExpressionTextSchema, queryTableFunctionSchema, viewTaggedQuerySchema]),
  ),
);

/** The tag names a view level accepts. */
export type ViewLevelTag = 'query' | 'unbound_query';

/** A tagged level with `body` under `tag`. */
export function withViewTaggedBody(tag: ViewLevelTag, body: ViewLevelBody): ViewTaggedQuery {
  return tag === 'query' ? { query: body } : { unbound_query: body };
}

const VIEW_LEVEL_TAGS: readonly ViewLevelTag[] = ['query', 'unbound_query'];

/** Whether a `from` slot holds a level tagged `query` or `unbound_query`, by the rule `isTaggedQuery` reads a block level with. */
export function isViewTaggedQuery(value: unknown): value is ViewTaggedQuery {
  return isTaggedWith(value, VIEW_LEVEL_TAGS);
}
