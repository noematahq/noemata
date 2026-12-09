import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import type { AbstractExpression } from '../../expression.ts';
import { withVariantsSchema } from '../with_variants.ts';
import { expressionSchema } from './index.ts';

export type WithExpression<T, C extends AbstractExpression> = T & (C | { expression: C });

/**
 * Creates a schema for `WithExpression<T, C>`. See `withVariantsSchema`
 * for the emitted JSON Schema shape — when the child is a `ts.taggedUnion`
 * the result is a single flat object with each variant key promoted to a
 * property.
 *
 * `name` is required and becomes the `$defs` key for the resulting
 * Definition — pick something descriptive following the existing
 * `Expr<Kind>Input` convention.
 */
export function withExpressionSchema<T>(
  name: string,
  basePropsSchema: Schema<T>,
): Definition<WithExpression<T, AbstractExpression>>;
export function withExpressionSchema<T, C extends AbstractExpression>(
  name: string,
  basePropsSchema: Schema<T>,
  childSchema: Schema<C>,
): Definition<WithExpression<T, C>>;
export function withExpressionSchema(
  name: string,
  baseProps: Schema,
  childSchema?: Schema,
): Definition {
  return withVariantsSchema(
    name,
    baseProps,
    childSchema ?? ts.lazy(() => expressionSchema),
    'expression',
  );
}
