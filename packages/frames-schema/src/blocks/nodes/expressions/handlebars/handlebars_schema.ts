import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * A Handlebars template. The string shorthand `"Hello, {{name}}!"` is
 * equivalent to `{ "template": "Hello, {{name}}!" }`.
 */
export interface ExprHandlebarsInput {
  template: string;
}

export type ExprHandlebarsTemplate = string | ExprHandlebarsInput;

const exprHandlebarsTemplateSchema = ts.exact<ExprHandlebarsTemplate>()(
  blocksDocument.def(
    'ExprHandlebarsInput',
    ts.oneOf([ts.string(), ts.robject({ template: ts.string() }, { additionalProperties: false })]),
  ),
);

/** The template rendered once per row of the `from` table. */
export type ExprHandlebarsRowsInput = OperableExpressionInput<ExprHandlebarsTemplate>;

const exprHandlebarsRowsInputSchema = ts.exact<ExprHandlebarsRowsInput>()(
  blocksDocument.def(
    'ExprHandlebarsRowsInput',
    // The object form shares its object with `from`, so the template object
    // here allows other properties.
    operableExpressionInputSchema<ExprHandlebarsTemplate>(
      ts.oneOf([ts.string(), ts.object({ template: ts.string() }, { required: ['template'] })]),
    ),
  ),
);

/**
 * `@expr/handlebars` renders a template against context values, or once per
 * row of a table when it has a `from`.
 */
export type ExprHandlebars = {
  '@expr/handlebars': ExprHandlebarsTemplate | ExprHandlebarsRowsInput;
};

export const exprHandlebarsSchema = ts.exact<ExprHandlebars>()(
  blocksDocument.def(
    'ExprHandlebars',
    ts.robject({
      '@expr/handlebars': ts.oneOf([exprHandlebarsTemplateSchema, exprHandlebarsRowsInputSchema]),
    }),
  ),
);

/** Operator form: the template rendered once per row of the incoming table. */
export type ExprHandlebarsOperator = ExprHandlebars;

export const exprHandlebarsOperatorSchema = ts.exact<ExprHandlebarsOperator>()(
  blocksDocument.def(
    'ExprHandlebarsOperator',
    ts.lazy(() => exprHandlebarsSchema),
  ),
);
