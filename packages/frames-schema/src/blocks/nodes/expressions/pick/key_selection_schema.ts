import { ts, type Schema } from '@noemata/tinyschema';
import { expressionShape } from '../../expressible.ts';
import { expressionSchema, type Expression } from '../index.ts';

/** Input shared by `@expr/pick` and `@expr/omit`: the object and the keys to keep or drop. */
export interface ExprKeySelectionInput {
  /** The object, or an expression that resolves to one. A non-object resolves to an empty object. */
  from: Expression | Record<string, unknown>;
  keys: string[];
}

/**
 * The input schema of a key selection; `from` splits on the expression shape
 * as `@expr/spread` parts do. Deferred because the expression graph is still
 * initializing when the pick and omit schemas are built.
 */
export const exprKeySelectionInputSchema: Schema<ExprKeySelectionInput> = ts.lazy(() =>
  ts.exact<ExprKeySelectionInput>()(
    ts.robject(
      {
        from: ts.ifThenElse(
          expressionShape,
          ts.lazy(() => expressionSchema),
          ts.raw<Record<string, unknown>>({ type: 'object', properties: {} }),
        ) as Schema<Expression | Record<string, unknown>>,
        keys: ts.array(ts.string()),
      },
      { additionalProperties: false },
    ),
  ),
);
