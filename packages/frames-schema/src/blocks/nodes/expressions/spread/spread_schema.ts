import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { expressionShape } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';

/**
 * One part of a spread: a literal object, or an expression resolving to one.
 * `T` is the object the surrounding slot expects, so every part is checked
 * against it — a spread of parts that each satisfy `T` produces a `T`.
 */
type ExprSpreadPart<T> = Expression | T;

/**
 * Input for `@expr/spread` — objects merged left to right, so a later part's
 * keys win. Use it to compose a map from pieces that are computed separately:
 * a base set of bindings plus an override, or several `@expr/object` pairs.
 *
 * A part resolving to a non-object contributes nothing.
 *
 * @example
 * ```json
 * {
 *   "@expr/spread": [
 *     { "service": "checkout" },
 *     { "@expr/object": ["env", { "@expr/get_context": "env" }] }
 *   ]
 * }
 * ```
 */
export type ExprSpreadInput<T = Record<string, unknown>> = ExprSpreadPart<T>[];

/**
 * Build the input schema from the schema of a single part.
 *
 * An expression *is* an object, so the two arms are split by
 * {@link expressionShape} rather than a `oneOf` — the same discriminator every
 * expressible slot uses, and the reason a `oneOf` would match twice here.
 */
function exprSpreadInputSchema(part: Schema): Schema {
  return ts.array(
    ts.ifThenElse(
      expressionShape,
      ts.lazy(() => expressionSchema),
      part,
    ),
  );
}

export type ExprSpread<T = Record<string, unknown>> = {
  '@expr/spread': ExprSpreadInput<T>;
};

// The part schema splits on `expressionShape`, which `ts.exact` can't match
// against the declared array type — pinned structurally instead.
export const exprSpreadSchema: Definition<ExprSpread> = blocksDocument.def(
  'ExprSpread',
  ts.robject({
    '@expr/spread': blocksDocument.def(
      'ExprSpreadInput',
      ts.lazy(() => exprSpreadInputSchema(ts.raw({ type: 'object', properties: {} }))),
    ),
  }),
);
