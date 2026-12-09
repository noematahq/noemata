import { ts, type Schema } from '@noemata/tinyschema';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { effectSourceSchema, type EffectSource } from './effect_source.ts';

/** Standalone effects take an explicit source in object or tuple form. */
export type EffectInput<P> = OperableExpressionInput<P, EffectSource>;

/** Props must leave their outer object open so the object form can add `from`. */
export function effectInputSchema<P>(props: Schema<P>): Schema<EffectInput<P>> {
  const from = ts.lazy(() => effectSourceSchema);
  return ts.oneOf([
    ts.tuple([from, effectPropsSchema(props)]),
    ts.allOf([ts.robject({ from }), props], { unevaluatedProperties: false }),
  ]);
}

/** Close an effect's operator props without admitting a standalone source. */
function effectPropsSchema<P>(props: Schema<P>): Schema<P> {
  return ts.allOf([props], { unevaluatedProperties: false });
}

/** Effects in operator position may select a source explicitly. */
export function effectOperatorInputSchema<P>(props: Schema<P>): Schema<P | EffectInput<P>> {
  return ts.oneOf([effectPropsSchema(props), effectInputSchema(props)]);
}
