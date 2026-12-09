import { ts } from '@noemata/tinyschema';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import { queryWhereExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import type { EmitBodyValue, EmitValue } from '../../effects/emit_schema.ts';
import { emitBodyValueSchema, emitAttributeMapSchema } from '../../effects/emit_schema.ts';
import { workflowsDocument } from '../../schema_documents.ts';

/** A fixed recommendation title. */
export interface RecommendationTitle {
  literal: string;
}

const recommendationTitleSchema = ts.exact<RecommendationTitle>()(
  workflowsDocument.def(
    'RecommendationTitle',
    ts.robject({ literal: ts.string({ minLength: 1 }) }, { additionalProperties: false }),
  ),
);

/** Conditional advice attached to a detection after alert evaluation. */
export interface RecommendationDefinition {
  /** Groups instances of the same advice. Defaults to the workflow reference. */
  name?: string;
  /** The advice as a short imperative sentence, such as `Add a retention TTL`. */
  title: RecommendationTitle;
  /** Details of the advice for one instance. */
  body: EmitBodyValue;
  /** A false or NULL predicate leaves the detection without advice. */
  where?: QueryValueExpressionText;
  attributes?: Record<string, EmitValue>;
}

export const recommendationDefinitionSchema = ts.exact<RecommendationDefinition>()(
  workflowsDocument.def(
    'Recommendation',
    ts.object(
      {
        name: ts.string(),
        title: recommendationTitleSchema,
        body: emitBodyValueSchema,
        where: queryWhereExpressionTextSchema,
        attributes: emitAttributeMapSchema,
      },
      { required: ['title', 'body'], additionalProperties: false },
    ),
  ),
);
