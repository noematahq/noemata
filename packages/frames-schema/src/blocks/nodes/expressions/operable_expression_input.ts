import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Expression } from './index.ts';
import { expressionSchema } from './index.ts';

/**
 * Surface form of an operable expression when used standalone (i.e.
 * outside `@expr/pipeline`).
 *
 * Two equivalent shapes are accepted:
 *   - tuple:  `[from, props]`
 *   - object: `{ from, ...props }`
 *
 * `P` must not declare a `from` key — `from` is the source slot that
 * the pipeline injects in operator context. `F` is what the `from`
 * slot accepts: an `Expression` by default; an expression that reads a
 * data source (`@expr/changes`, `@expr/baseline`) widens it to the
 * block `from` vocabulary (table identifier, tagged query, expression,
 * inline data).
 */
export type OperableExpressionInput<P, F = Expression> = [F, P] | ({ from: F } & P);

/**
 * Schema for `OperableExpression<P>`. Accepts either the tuple form
 * or the `{ from, ...props }` object form. Pass `from` to widen the
 * source slot beyond an expression.
 */
export function operableExpressionInputSchema<P, F = Expression>(
  props: Schema<P>,
  from?: Schema<F>,
): Schema<OperableExpressionInput<P, F>> {
  const fromSchema: Schema = from ?? ts.lazy(() => expressionSchema);
  return ts.oneOf([
    ts.tuple([fromSchema, props]),
    ts.allOf([ts.object({ from: fromSchema }, { required: ['from'] }), props]),
  ]) as Schema<OperableExpressionInput<P, F>>;
}

/**
 * Collapse either surface form of `OperableExpressionInput<P>` to a
 * uniform `{ from, props }` pair.
 */
export function normalizeOperableExpressionInput<P, F = Expression>(
  input: OperableExpressionInput<P, F>,
): {
  from: F;
  props: P;
} {
  if (Array.isArray(input)) {
    const [from, props] = input;
    return { from, props };
  }
  const { from, ...rest } = input;
  return { from: from as F, props: rest as unknown as P };
}
