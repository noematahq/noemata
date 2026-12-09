import { ts } from '@noemata/tinyschema';
import { workflowsDocument } from '../schema_documents.ts';
import { exprLogSchema, type ExprLog } from './log_schema.ts';
import { exprEmitSchema, type ExprEmit } from './emit_schema.ts';
import { exprHTTPSchema, type ExprHTTP } from './http_schema.ts';
import { exprAssertSchema, type ExprAssert } from './assert_schema.ts';
import { exprConnectSchema, type ExprConnect } from './connect_schema.ts';
import { exprAgentSessionSchema, type ExprAgentSession } from './agent_session_schema.ts';

/** Standalone effects available to invocation hosts. */
export type EffectExpression =
  ExprLog | ExprEmit | ExprHTTP | ExprAssert | ExprConnect | ExprAgentSession;
export const effectExpressionSchema = ts.exact<EffectExpression>()(
  workflowsDocument.def(
    'EffectExpression',
    ts.lazy(() =>
      ts.taggedUnion([
        exprLogSchema,
        exprEmitSchema,
        exprHTTPSchema,
        exprAssertSchema,
        exprConnectSchema,
        exprAgentSessionSchema,
      ]),
    ),
  ),
);
