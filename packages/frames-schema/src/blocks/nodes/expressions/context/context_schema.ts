import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ContextExtend } from '../../blocks/context/context_extend_schema.ts';
import { contextExtendSchema } from '../../blocks/context/context_extend_schema.ts';
import {
  expressionSchema,
  expressionOperatorSchema,
  type Expression,
  type ExpressionOperator,
} from '../index.ts';
import type { WithExpression } from '../with_expression.ts';
import { withExpressionSchema } from '../with_expression.ts';

export type ExprContextValueInput = WithExpression<
  {
    extend: ContextExtend;
  },
  Expression
>;

const exprContextInputSchema: Schema<ExprContextValueInput> = withExpressionSchema(
  'ExprContextInput',
  ts.robject({ extend: ts.lazy(() => contextExtendSchema) }),
  ts.lazy(() => expressionSchema),
);

/**
 * `@expr/context` resolves to whatever it wraps, so a narrowed position applies
 * to the wrapper itself. Alone among the polymorphic expressions it carries no
 * authored value — it re-enters the slot — so this pins only where the wrapped
 * expression sits. The *inlined* alternative (an `@expr/*` key alongside
 * `extend`) is covered by re-applying the whole value bag to the wrapper, which
 * the caller composes on.
 */
export function exprContextValueSchema(expression: Schema): Schema {
  return ts.object({ expression });
}

/**
 * The id half of the same wrapper. {@link exprContextInputSchema} admits every
 * expression id inline, so a narrowed union has to re-apply its own admitted
 * set here — otherwise `{ "@expr/context": { "extend": {}, "@expr/query": … } }`
 * smuggles a table into a `string` slot.
 */
export function narrowedExprContextSchema(
  admittedIds: Schema,
): Schema<{ '@expr/context': ExprContextValueInput }> {
  return ts.robject({
    '@expr/context': ts.allOf([
      exprContextInputSchema,
      ts.any<ExprContextValueInput>({
        propertyNames: ts.anyOf([
          admittedIds,
          ts.raw<string>({ type: 'string', enum: ['extend', 'expression'] }),
        ]),
      }),
    ] as const),
  });
}

export type ExprContext = {
  '@expr/context': ExprContextInput;
};

export const exprContextSchema = ts.exact<ExprContext>()(
  blocksDocument.def(
    'ExprContext',
    ts.robject({
      '@expr/context': ts.lazy(() => ts.anyOf([exprContextInputSchema, exprContextFromSchema])),
    }),
  ),
);

/** A context operator scopes its child operator over the incoming or explicit source. */
export type ExprContextOperatorProps = WithExpression<
  { extend: ContextExtend },
  ExpressionOperator
>;
export type ExprContextOperatorInput =
  ExprContextInput | ExprContextOperatorProps | OperableExpressionInput<ExprContextOperatorProps>;
export type ExprContextOperator = { '@expr/context': ExprContextOperatorInput };
const exprContextOperatorPropsSchema: Schema<ExprContextOperatorProps> = withExpressionSchema(
  'ExprContextOperatorProps',
  ts.object(
    { extend: ts.lazy(() => contextExtendSchema), from: ts.lazy(() => expressionSchema) },
    { required: ['extend'] },
  ),
  ts.lazy(() => expressionOperatorSchema),
);
const exprContextFromSchema = operableExpressionInputSchema(exprContextOperatorPropsSchema);
export type ExprContextInput =
  ExprContextValueInput | OperableExpressionInput<ExprContextOperatorProps>;
export const exprContextOperatorSchema = ts.exact<ExprContextOperator>()(
  blocksDocument.def(
    'ExprContextOperator',
    ts.robject({
      '@expr/context': ts.anyOf([
        exprContextInputSchema,
        exprContextOperatorPropsSchema,
        exprContextFromSchema,
      ]),
    }),
  ),
);
