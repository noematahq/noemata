import { ts } from '@noemata/tinyschema';
import {
  type Expressible,
  expressibleStringSchema,
  expressibleValueSchema,
  asExpressibleSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { workflowsDocument } from '../schema_documents.ts';
import { expressionSchema, type Expression } from '../blocks/nodes/expressions/index.ts';
import { effectInputSchema, effectOperatorInputSchema, type EffectInput } from './effect_input.ts';

/** HTTP request declaration; execution requires a connector invocation capability. */
export interface HTTPRequest {
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: Expressible<string>;
  headers?: Record<string, Expressible<string>>;
  authentication?:
    { bearer: Expression } | { basic: { username: Expressible<string>; password: Expression } };
  body?:
    | { json: unknown }
    | { text: Expressible<string> }
    | { form: Expressible<Record<string, string>> };
  timeout_ms?: number;
}

function httpRequestProperties() {
  return {
    method: ts.string({ enum: ts.enum('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE') }),
    url: ts.lazy(() => expressibleStringSchema),
    headers: ts.object(
      {},
      {
        propertyNames: ts.string({ pattern: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$(?![\\s\\S])" }),
        additionalProperties: ts.lazy(() => expressibleStringSchema),
      },
    ),
    authentication: ts.taggedUnion([
      ts.robject({ bearer: ts.lazy(() => expressionSchema) }, { additionalProperties: false }),
      ts.robject(
        {
          basic: ts.robject(
            {
              username: ts.lazy(() => expressibleStringSchema),
              password: ts.lazy(() => expressionSchema),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
    body: ts.taggedUnion([
      ts.robject({ json: ts.lazy(() => expressibleValueSchema) }, { additionalProperties: false }),
      ts.robject({ text: ts.lazy(() => expressibleStringSchema) }, { additionalProperties: false }),
      ts.robject({ form: ts.lazy(() => httpFormSchema) }, { additionalProperties: false }),
    ]),
    timeout_ms: ts.number({ minimum: 1, multipleOf: 1 }),
  };
}
const httpRequestSchema = ts.exact<HTTPRequest>()(
  workflowsDocument.def('HTTPRequest', ts.object(httpRequestProperties(), { required: ['url'] })),
);

const httpFormSchema = asExpressibleSchema<Record<string, string>>(
  'HTTPForm',
  ts.object({}, { additionalProperties: ts.string() }),
);

export type ExprHTTP = { '@expr/http': EffectInput<HTTPRequest> };
export type ExprHTTPOperator = { '@expr/http': HTTPRequest | EffectInput<HTTPRequest> };

export const exprHTTPSchema = ts.exact<ExprHTTP>()(
  workflowsDocument.def(
    'ExprHTTP',
    ts.robject(
      { '@expr/http': effectInputSchema(httpRequestSchema) },
      { additionalProperties: false },
    ),
  ),
);
export const exprHTTPOperatorSchema = ts.exact<ExprHTTPOperator>()(
  workflowsDocument.def(
    'ExprHTTPOperator',
    ts.robject(
      { '@expr/http': effectOperatorInputSchema(httpRequestSchema) },
      { additionalProperties: false },
    ),
  ),
);
