import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  templateUseInputSchema,
  type TemplateUseInput,
  type TemplateUseReference,
  templateUseReferenceProperties,
} from '../../../../templates/use_template_input_schema.ts';
import { expressionSchema, type Expression } from '../index.ts';

export type ExprUseInput =
  TemplateUseInput | [Expression, TemplateUseInput] | ({ from: Expression } & TemplateUseReference);
export type ExprUse = { '@expr/use': ExprUseInput };
export type ExprUseOperator = ExprUse;

export const exprUseOperatorSchema = ts.exact<ExprUseOperator>()(
  blocksDocument.def(
    'ExprUseOperator',
    ts.lazy(() => exprUseSchema),
  ),
);

/** The input forms of `@expr/use` and `@expr/use_lazy`. */
function exprUseInputSchema() {
  return ts.oneOf([
    templateUseInputSchema,
    ts.tuple([expressionSchema, templateUseInputSchema]),
    ts.object(
      { from: expressionSchema, ...templateUseReferenceProperties() },
      { required: ['from', 'ref'], additionalProperties: false },
    ),
  ]);
}

export const exprUseSchema = ts.exact<ExprUse>()(
  blocksDocument.def(
    'ExprUse',
    ts.robject({
      '@expr/use': ts.lazy(exprUseInputSchema),
    }),
  ),
);

/**
 * `@expr/use_lazy` takes the same input as `@expr/use` and loads the
 * referenced template file when the expression compiles.
 */
export type ExprUseLazy = { '@expr/use_lazy': ExprUseInput };
export type ExprUseLazyOperator = ExprUseLazy;

export const exprUseLazyOperatorSchema = ts.exact<ExprUseLazyOperator>()(
  blocksDocument.def(
    'ExprUseLazyOperator',
    ts.lazy(() => exprUseLazySchema),
  ),
);

export const exprUseLazySchema = ts.exact<ExprUseLazy>()(
  blocksDocument.def(
    'ExprUseLazy',
    ts.robject({
      '@expr/use_lazy': ts.lazy(exprUseInputSchema),
    }),
  ),
);
