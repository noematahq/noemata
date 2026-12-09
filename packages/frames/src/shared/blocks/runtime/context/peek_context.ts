import { switchAll, take } from 'rxjs';
import type { ContextKeyLike } from './context_key.ts';
import type { ReadableContext } from './readable_context.ts';

/** The result of a synchronous context peek — distinguishes "emitted `undefined`" from "did not emit". */
export type PeekedContextValue<T> = { emitted: true; value: T } | { emitted: false };

/**
 * Read a context value synchronously, double-unwrapping the
 * `Observable<Observable<T>>` proxy `get` returns, and report whether the
 * source emitted at all. Only captures a value the source replays on
 * subscribe — safe for values injected as `@expr/literal` /
 * `BehaviorSubject`, which replay synchronously; a still-pending async
 * value reports `{ emitted: false }`.
 */
export function peekContextValue<T>(
  context: ReadableContext,
  key: ContextKeyLike<T>,
): PeekedContextValue<T> {
  if (!context.has(key)) {
    return { emitted: false };
  }
  let result: PeekedContextValue<T> = { emitted: false };
  context
    .get<T>(key)
    .pipe(switchAll(), take(1))
    .subscribe((value) => {
      result = { emitted: true, value };
    })
    .unsubscribe();
  return result;
}

/**
 * Read a context value synchronously, collapsing "absent" and "has not
 * emitted synchronously" to `undefined`. This is the synchronous
 * counterpart to `readContextValue` (which awaits); use
 * {@link peekContextValue} when the distinction matters.
 */
export function peekContext<T>(context: ReadableContext, key: ContextKeyLike<T>): T | undefined {
  const peeked = peekContextValue(context, key);
  return peeked.emitted ? peeked.value : undefined;
}
