import { map, of, Subject } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ContextKeyLike } from '../context/context_key.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { useCompiler } from './use_compiler.ts';
import { useMemo } from './use_memo.ts';
import { useObservableSync } from './use_observable_sync.ts';
import { useReadableContext } from './use_readable_context.ts';

/**
 * Returns the writable `Subject<T>` backing a context binding, or `undefined`
 * when the key is absent. (Replaces the older `useOptionalContextBinding$`.)
 *
 * Reads the binding's *subject* — not its emitted values — so a writer (a brush
 * committing a range, the timerange picker) gets the write side without
 * re-cycling on every value change. Throws when the key is bound to a
 * non-`Subject` (a computed/derived value can't be written).
 *
 * The subject is unwrapped during compile, because a writer needs its identity
 * synchronously to build a handler. That makes this a **block-reducer hook**: a
 * reducer runs only after its enclosing context has published, whereas an
 * expression in an `extend` map is evaluated while sibling slots are still
 * declared-but-empty, and would park on one forever. A reader that only reads
 * wants {@link useOptionalContext$}, which defers the read to subscribe time.
 *
 * @param key  The context key to resolve.
 * @param ctx  Optional explicit context to read from; defaults to the current one.
 */
export function useSubject$<T>(
  key: ContextKeyLike<T>,
  ctx?: ReadableContext,
): Subject<T> | undefined {
  const defaultCtx = useReadableContext();

  const context = ctx ?? defaultCtx;

  const outerFromContext$ = context.has(key) ? context.get<T>(key) : undefined;

  const outer$ = useMemo(() => {
    return (
      outerFromContext$?.pipe(
        map((inner$) => {
          if (inner$ instanceof Subject) {
            return inner$ as Subject<T>;
          }
          throw new Error(`Expected Subject for ${key.toString()}, got ${typeof inner$}`);
        }),
      ) ?? of(undefined)
    );
  }, [outerFromContext$]);

  const maybeSubject$ = useObservableSync(outer$);

  return maybeSubject$;
}

/**
 * Compile a two-way binding `Expression` to the writable `Subject<T>` it
 * resolves to. Because `compile()` preserves `Subject` identity, a
 * compiled `@expr/state` / `@expr/raw(subject)` is directly writable.
 *
 * Unlike {@link useSubject$} (which keys off a context key and returns
 * `undefined` when the key is absent), this takes the binding as an
 * `Expression`, so callers default an omitted binding to an in-memory
 * `@expr/state` before calling. The expression therefore always resolves
 * to a subject; a non-`Subject` result is a programming error and throws.
 */
export function useSubjectExpression$<T>(expr: Expression): Subject<T> {
  return useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    const compiled$ = compile(expr, compilationContext);

    if (compiled$ instanceof Subject) {
      return compiled$ as Subject<T>;
    }
    throw new Error(`Expected a writable Subject binding, got ${typeof compiled$}`);
  }, [expr]);
}
