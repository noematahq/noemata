import { Subject, type Observable } from 'rxjs';
import type { ExpressionSlot } from '../runtime/expressions/expression_slot.ts';

/**
 * What `slot` hands to a caller: the `Subject` it follows, by identity, so the
 * caller can write through it, or its `output$` otherwise.
 */
export function slotBinding$<T>(slot: ExpressionSlot<T>): Observable<T> {
  const current = slot.current$;
  return current instanceof Subject ? current : slot.output$;
}
