import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/literal`. The value itself becomes the expression
 * output — no transformation, no compilation.
 */
export type ExprLiteral<T = unknown> = {
  '@expr/literal': T;
};

/**
 * The payload is the output verbatim, so a narrowed position applies its value
 * type to it directly. Unlike the other polymorphic expressions the payload is
 * always a bare value, never a nested expression — `@expr/literal` exists
 * precisely so its input is never compiled.
 */
export function exprLiteralInputSchema<T>(value: Schema<T>): Schema<T> {
  return value;
}

export const exprLiteralSchema: Definition<ExprLiteral> = blocksDocument.def(
  'ExprLiteral',
  ts.robject({
    '@expr/literal': exprLiteralInputSchema(ts.any()),
  }),
);
