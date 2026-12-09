import type { Observable } from 'rxjs';
import { constantSource, deferSource } from '../expressions/expression_source.ts';
import type { ContextKeyLike } from './context_key.ts';
import type { ReadableContext } from './readable_context.ts';

const UNDEFINED$ = constantSource(undefined);

/**
 * The values of `key` in `context`, or one `undefined` when no scope declares
 * `key`. The context is checked at subscription time, so a declared key whose
 * value has not been published yet is awaited. The stream is an
 * `ExpressionSource`, which checks the context on its first `evaluate()`.
 */
export function optionalContextValue$<T>(
  key: ContextKeyLike<T>,
  context: ReadableContext,
): Observable<T | undefined> {
  return deferSource<T | undefined>(() => (context.has(key) ? context.value$(key) : UNDEFINED$));
}
