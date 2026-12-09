import type { DynamicStructuredQuery } from '@noemata/sql/structured_query.ts';
import {
  createStructuredQueryClauseSchemas,
  createStructuredQuerySchema,
} from '@noemata/sql/structured_query.ts';
import type { QueryText } from '@noemata/sql/query_fragment.ts';
import { queryTextSchema } from '@noemata/sql/query_fragment.ts';
import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { resourcesDocument } from '../../schema_documents.ts';
import { viewLevelOptionsSchema, type ViewLevelOptions } from '../../view/view_from.ts';
import {
  asResourceExpressibleSchema,
  type ResourceExpression,
  type ResourceExpressible,
} from './resource_expression.ts';

/**
 * A structured query level of an inline view. Resource expressions are accepted
 * in `from` slots, `with` CTE bodies, and clause values.
 */
export type ResourceViewLevelQuery = DynamicStructuredQuery<
  ResourceViewTaggedQuery | ResourceExpression,
  ResourceExpression
> &
  ViewLevelOptions;

/** SQL text or a structured query level for an inline view. */
export type ResourceViewLevelBody = QueryText | ResourceViewLevelQuery;

/** A nested query level in a structured inline view query. */
export type ResourceViewTaggedQuery =
  { query: ResourceViewLevelBody } | { unbound_query: ResourceViewLevelBody };

/** An inline view query body or a resource expression that evaluates to one. */
export type InlineViewQuery = ResourceExpressible<ResourceViewLevelBody>;

const resourceQueryClauses = createStructuredQueryClauseSchemas((name, literal) =>
  asResourceExpressibleSchema(`Resource${name}`, literal),
);

const resourceViewLevelBodySchema: Schema<ResourceViewLevelBody> =
  ts.exact<ResourceViewLevelBody>()(
    resourcesDocument.def(
      'ResourceViewLevelBody',
      ts.oneOf([
        queryTextSchema,
        ts.allOf(
          [
            createStructuredQuerySchema<
              ResourceViewTaggedQuery | ResourceExpression,
              ResourceExpression
            >(
              ts.lazy(
                (): Schema<ResourceViewTaggedQuery | ResourceExpression> =>
                  resourceNestedQuerySchema,
              ),
              resourceQueryClauses,
            ),
            viewLevelOptionsSchema,
          ],
          { unevaluatedProperties: false },
        ),
      ]),
    ),
  );

const resourceViewTaggedQuerySchema = ts.exact<ResourceViewTaggedQuery>()(
  resourcesDocument.def(
    'ResourceViewTaggedQuery',
    ts.taggedUnion([
      ts.robject({ query: resourceViewLevelBodySchema }, { additionalProperties: false }),
      ts.robject({ unbound_query: resourceViewLevelBodySchema }, { additionalProperties: false }),
    ]),
  ),
);

const resourceNestedQuerySchema = asResourceExpressibleSchema(
  'ResourceViewNestedQuery',
  resourceViewTaggedQuerySchema,
);

export const inlineViewQuerySchema = asResourceExpressibleSchema(
  'InlineViewQuery',
  resourceViewLevelBodySchema,
);
