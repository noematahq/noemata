import type { ExtractVariant } from '@noemata/std/variant.ts';
import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import { expressionShape } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument, resourcesDocument } from '../../schema_documents.ts';
import type { ExprId } from '../../blocks/nodes/expressions/expression_ids.ts';
import type { Expression } from '../../blocks/nodes/expressions/index.ts';
import { narrowedExpressionDefinitions } from '../../blocks/nodes/expressions/narrowed_expression.ts';

/** Expressions accepted in resources files and resource templates. They cannot read data, time, or UI state. */
export const RESOURCE_EXPRESSION_IDS = [
  '@expr/case',
  '@expr/concat',
  '@expr/from_settings',
  '@expr/get',
  '@expr/get_context',
  '@expr/handlebars',
  '@expr/json_parse',
  '@expr/literal',
  '@expr/merge_map',
  '@expr/object',
  '@expr/struct/query',
  '@expr/spread',
  '@expr/use',
] as const satisfies readonly ExprId[];

/** An expression a resources file or resource template accepts. */
export type ResourceExpression = ExtractVariant<
  Expression,
  (typeof RESOURCE_EXPRESSION_IDS)[number]
>;

/** A resource field: a value, or a {@link ResourceExpression} that evaluates to it. */
export type ResourceExpressible<T> = ResourceExpression | T;

/** The union of {@link ResourceExpression} variants. */
const resourceExpressionSchema: Definition<ResourceExpression> = narrowedExpressionDefinitions(
  blocksDocument,
  {
    ids: RESOURCE_EXPRESSION_IDS,
    signature: 'Resource',
  },
).head as Definition<ResourceExpression>;

/** Creates a `name` schema that accepts `valueSchema` or a resource expression. */
export function asResourceExpressibleSchema<T>(
  name: string,
  valueSchema: Schema<T>,
): Definition<ResourceExpressible<T>> {
  return resourcesDocument.def(
    name,
    ts.ifThenElse(expressionShape, resourceExpressionSchema, valueSchema),
  ) as Definition<ResourceExpressible<T>>;
}
