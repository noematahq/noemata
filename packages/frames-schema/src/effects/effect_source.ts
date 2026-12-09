import { ts, type Schema } from '@noemata/tinyschema';
import { templateExpressionSchema, type TemplateExpression } from './template_expression.ts';

/** A named table or an expression supplying input within an effect-capable invocation. */
export type EffectSource = string | TemplateExpression;
export const effectSourceSchema: Schema<EffectSource> = ts.oneOf([
  ts.string(),
  ts.lazy(() => templateExpressionSchema),
]);
