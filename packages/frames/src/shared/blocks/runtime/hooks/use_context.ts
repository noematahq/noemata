import { map, type Observable } from 'rxjs';
import type { ContextKeyLike } from '../context/context_key.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import type { AsyncValue } from '../async_value.ts';
import { ContextKeyNotFoundError } from '../context/context_errors.ts';
import { optionalContextValue$ } from '../context/optional_context_value.ts';
import { useMemo } from './use_memo.ts';
import { useObservable } from './use_observable.ts';
import { useReadableContext } from './use_readable_context.ts';

/**
 * The values behind a context key as a stream, or a stream of `undefined` when
 * the key is absent. Nothing is unwrapped during compile: the slot is read
 * inside a `defer`, so a key a sibling has declared but not yet published is
 * awaited rather than suspending the reader on an empty slot. Readers of the
 * same slot share the stream the declaring context keeps for it
 * ({@link ReadableContext.value$}).
 *
 * @param key The context key to resolve.
 * @param ctx Explicit context to read from; defaults to the current one. Pass
 *   the context a `compile()` call was handed — a hook resolves against the *node's*
 *   scope, which for an entry in a `@block/context`'s `extend` is the enclosing
 *   one rather than the scope that block opens.
 */
export function useOptionalContext$<T>(
  key: ContextKeyLike<T>,
  ctx?: ReadableContext,
): Observable<T | undefined> {
  const defaultContext = useReadableContext();
  // Keyed on the context itself, not the `Hooks` holding it — that is what the
  // deferred read below resolves against, and pinning the same object the
  // `has` probe saw keeps the two from disagreeing.
  const context = ctx ?? defaultContext;

  const has = context.has(key);

  return useMemo(() => optionalContextValue$(key, context), [has, key, context]);
}

/**
 * Returns the Observable for a context value, following source replacements.
 * Does not subscribe — the caller manages the subscription lifecycle. Errors
 * with `ContextKeyNotFoundError` when the key is absent.
 *
 * Accepts both typed `ContextKey<T>` and raw string keys.
 */
export function useContext$<T>(key: ContextKeyLike<T>): Observable<T> {
  const ctx$ = useOptionalContext$(key);
  const ctx = useReadableContext();

  return useMemo(() => {
    return ctx$.pipe(
      map((val) => {
        if (val === undefined) {
          throw new ContextKeyNotFoundError(key, ctx);
        }
        return val;
      }),
    );
  }, [key, ctx$, ctx]);
}

/**
 * Subscribes to a context value and returns the current value,
 * wrapped in an AsyncValue.
 *
 * Subscribes to {@link useContext$} with a single `useObservable`. When the
 * context source is replaced, the old source is unsubscribed — aborting
 * in-flight work via `finalize()` and `refCount` — and the new one subscribed.
 */
export function useContext<T>(key: ContextKeyLike<T>): AsyncValue<T> {
  const value$ = useContext$(key);
  return useObservable<T>(value$);
}

export function useOptionalContext<T>(key: ContextKeyLike<T>): AsyncValue<T | undefined> {
  const value$ = useOptionalContext$(key);
  return useObservable<T | undefined>(value$);
}
