import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { EffectSource } from '@noemata/frames-schema/effects/effect_source.ts';

/** Resolve named table sources through the existing query expression. */
export function effectSourceExpression(source: EffectSource): Expression {
  return typeof source === 'string' ? { '@expr/query': { from: source } } : asExpression(source);
}
