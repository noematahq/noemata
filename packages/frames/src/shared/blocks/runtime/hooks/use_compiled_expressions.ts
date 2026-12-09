import { catchError, type Observable } from 'rxjs';
import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import { BlockSuspendSignal, ExpressionPathError } from '../engine_errors.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { useCompiler } from './use_compiler.ts';
import { useMemoArray } from './use_memo_array.ts';

/**
 * An input to compile, labelled with the authored position it sits at. The
 * path names that position in a failure message — it is not the compile key,
 * which is positional and identity-reset (see {@link useCompiledExpressions}).
 */
export interface CompilableExpression<T = unknown> {
  path: string;
  expression: BindableInput<T>;
}

/**
 * Compile a positional list of inputs, one observable per input, in order.
 *
 * Each input compiles in its own child scope that resets when the input at
 * that position changes identity, so an instance's state — an `@expr/state`
 * subject, a cache — never carries over to a different expression that
 * shifted into the slot. Keying the scope by the authored
 * path instead would do exactly that: a positional path (`[0]`, `case:0`) is
 * reused by whatever moves into the position when a sibling is removed.
 *
 * `deps` must cover whatever `entries` was derived from: the per-item callback
 * reads its path from `entries` by index and only re-runs when the input at
 * that position changed or `deps` did.
 */
export function useCompiledExpressions<T = unknown>(
  entries: ReadonlyArray<CompilableExpression<T>>,
  deps: unknown[],
  context: ReadableContext,
): Array<Observable<T>> {
  return useMemoArray(
    entries.map((entry) => entry.expression),
    (expression, index) => {
      const compile = useCompiler();
      const { path } = entries[index]!;
      // An instance can fail synchronously (before the stream exists) or on the
      // stream, so both paths are attributed.
      try {
        return compile<T>('expression', expression, context).pipe(
          catchError((cause) => attributeToPath(path, cause)),
        );
      } catch (cause) {
        return attributeToPath(path, cause);
      }
    },
    [...deps, context],
  );
}

/** Re-throw `cause` labelled with the authored position it came from. */
function attributeToPath(path: string, cause: unknown): never {
  // A suspension is control flow, not a failure — the engine has to see it
  // unwrapped to retry the cycle.
  if (BlockSuspendSignal.is(cause)) {
    throw cause;
  }
  throw new ExpressionPathError(path, { cause });
}
