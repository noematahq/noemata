import { ts } from '@noemata/tinyschema';
import { workflowsDocument } from '../schema_documents.ts';
import { exprHTTPOperatorSchema, type ExprHTTPOperator } from './http_schema.ts';
import { exprAssertOperatorSchema, type ExprAssertOperator } from './assert_schema.ts';
import { exprConnectOperatorSchema, type ExprConnectOperator } from './connect_schema.ts';
import {
  exprAgentSessionOperatorSchema,
  type ExprAgentSessionOperator,
} from './agent_session_schema.ts';
import type { ExprEmitOperator } from './emit_schema.ts';
import { exprEmitOperatorSchema } from './emit_schema.ts';
import type { ExprLogOperator } from './log_schema.ts';
import { exprLogOperatorSchema } from './log_schema.ts';

/** Effect declarations restricted to trigger hosts. */
export type EffectOperator =
  | ExprLogOperator
  | ExprEmitOperator
  | ExprHTTPOperator
  | ExprAssertOperator
  | ExprConnectOperator
  | ExprAgentSessionOperator;

export const effectOperatorSchema = ts.exact<EffectOperator>()(
  workflowsDocument.def(
    'EffectOperator',
    ts.lazy(() =>
      ts.taggedUnion([
        exprLogOperatorSchema,
        exprEmitOperatorSchema,
        exprHTTPOperatorSchema,
        exprAssertOperatorSchema,
        exprConnectOperatorSchema,
        exprAgentSessionOperatorSchema,
      ]),
    ),
  ),
);
