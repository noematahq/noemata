import type { Observable } from 'rxjs';
import type { ReadableContext } from '../blocks/runtime/context/readable_context.ts';
import { deferSource } from '../blocks/runtime/expressions/expression_source.ts';
import { EffectOutsideTriggerError } from './effect_errors.ts';
import { TriggerContext, type TriggerContextValue } from './trigger_context.ts';

/**
 * Returns the required trigger context from `context`. If it is missing,
 * fails with {@link EffectOutsideTriggerError} with the effect name. The
 * stream is an `ExpressionSource`.
 */
export function triggerContextValue$(
  effectType: string,
  context: ReadableContext,
): Observable<TriggerContextValue> {
  return deferSource(() => {
    if (!context.has(TriggerContext)) {
      throw new EffectOutsideTriggerError(effectType);
    }
    return context.value$(TriggerContext);
  });
}
