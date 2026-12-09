import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AsyncValue } from '../async_value.ts';
import { resolved } from '../async_value.ts';
import { ExpressionInstance } from '../expressions/expression_instance.ts';
import { useCompiler } from './use_compiler.ts';
import { useBranchScope } from './use_keyed_scopes.ts';
import { useReadableContext } from './use_readable_context.ts';
import { useMemo } from './use_memo.ts';
import { useObservable } from './use_observable.ts';

/**
 * Resolves an expressible property using the current context's
 * `ExpressionRegistry`.
 *
 * - Raw values (not expressions) return a `resolved` `AsyncValue`
 *   immediately with zero Observable overhead.
 * - Expressions are compiled via `useCompiler` and subscribed to
 *   via `useObservable`. Memoization is the instance's
 *   responsibility — this hook does not add its own `useMemo`
 *   layer.
 *
 * - An {@link ExpressionInstance} is subscribed to via its `output$`.
 *
 * The expression path runs inside a keyed child scope so that
 * `useObservable`'s hook slots are isolated from the parent.
 * This allows a value to switch between expression and raw
 * across cycles without causing a `HookCountMismatchError`.
 */
export function useExpressionValue<T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T>,
): AsyncValue<T>;
export function useExpressionValue<T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T> | undefined,
): AsyncValue<T | undefined>;
export function useExpressionValue<T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T> | undefined,
): AsyncValue<T | undefined> {
  const context = useReadableContext();
  if (value instanceof ExpressionInstance) {
    return useBranchScope('instance').run(() => useObservable(value.output$));
  }
  // `useCompiler` inside the arm that uses it, not above the branch: the arm
  // then owns the compiled expression's scope, and a raw value pays none of the
  // registry lookup (which can suspend) for an expression it never evaluates.
  return useBranchScope(isExpression(value) ? 'expr' : 'raw').run(() =>
    isExpression(value)
      ? useObservable(useCompiler()<T>(value, context))
      : useMemo(() => resolved(value), [value]),
  );
}
