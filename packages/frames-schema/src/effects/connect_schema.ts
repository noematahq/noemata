import { ts, type Definition } from '@noemata/tinyschema';
import { workflowsDocument } from '../schema_documents.ts';
import { expressionSchema, type Expression } from '../blocks/nodes/expressions/index.ts';
import {
  templateUseInputSchema,
  templateUseReferenceProperties,
  type TemplateUseInput,
  type TemplateUseReference,
} from '../templates/use_template_input_schema.ts';

/** A connector entry ref, `<path>#<name>`; `params` is the invocation input, validated against the connector's `input` schema. */
export type ConnectorCall = TemplateUseReference;

/** A bare ref names a connector without input; the object form binds `params`. */
export type ConnectorCallInput = TemplateUseInput;

/**
 * Input of `@expr/connect`: a connector call, or a call with an explicit
 * source in tuple or object form. The source is the value the connector's
 * `execute` receives when it is an operator.
 */
export type ExprConnectInput =
  ConnectorCallInput | [Expression, ConnectorCallInput] | ({ from: Expression } & ConnectorCall);

export type ExprConnect = { '@expr/connect': ExprConnectInput };
export type ExprConnectOperator = ExprConnect;

export const exprConnectSchema: Definition<ExprConnect> = workflowsDocument.def(
  'ExprConnect',
  ts.robject(
    {
      '@expr/connect': ts.lazy(() =>
        ts.oneOf([
          templateUseInputSchema,
          ts.tuple([expressionSchema, templateUseInputSchema]),
          ts.object(
            { from: expressionSchema, ...templateUseReferenceProperties() },
            { required: ['from', 'ref'], additionalProperties: false },
          ),
        ]),
      ),
    },
    { additionalProperties: false },
  ),
);

export const exprConnectOperatorSchema: Definition<ExprConnectOperator> = workflowsDocument.def(
  'ExprConnectOperator',
  ts.lazy(() => exprConnectSchema),
);

/** Returns the call and its explicit source, when the input names one. */
export function normalizeConnectInput(input: ExprConnectInput): {
  from: Expression | null;
  call: ConnectorCall;
} {
  if (Array.isArray(input)) {
    const [from, call] = input;
    return { from, call: typeof call === 'string' ? { ref: call } : call };
  }
  if (typeof input === 'string') {
    return { from: null, call: { ref: input } };
  }
  if ('from' in input) {
    const { from, ...call } = input;
    return { from, call };
  }
  return { from: null, call: input };
}
