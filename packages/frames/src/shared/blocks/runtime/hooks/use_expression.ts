import { of, type Observable } from 'rxjs';
import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { ExpressionInstance } from '../expressions/expression_instance.ts';
import type { ExpressionCompilationContext } from './use_compiler.ts';
import { useCompiler } from './use_compiler.ts';
import { useBranchScope } from './use_keyed_scopes.ts';
import { useReadableContext } from './use_readable_context.ts';
import { useMemo } from './use_memo.ts';

/**
 * Resolves an expressible property using the current context's
 * `ExpressionRegistry`.
 *
 * Expressions are compiled via `useCompiler` and returned
 * immediately. An {@link ExpressionInstance} returns its `output$`.
 */
export function useExpression$<T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T>,
  overrides?: ExpressionCompilationContext,
): Observable<T>;
export function useExpression$<T, U>(
  value: BindableInput<T> | ExpressionInstance<unknown, U>,
  overrides?: ExpressionCompilationContext,
): Observable<U>;
export function useExpression$<T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T> | undefined,
  overrides?: ExpressionCompilationContext,
): Observable<T | undefined>;
export function useExpression$<T, U>(
  value: BindableInput<T> | ExpressionInstance<unknown, U> | undefined,
  overrides: ExpressionCompilationContext,
): Observable<U | undefined>;

export function useExpression$<T, U = T>(
  value: BindableInput<T> | ExpressionInstance<unknown, T | U> | undefined,
  overrides?: ExpressionCompilationContext,
): Observable<T | U | undefined> {
  const context = overrides ?? useReadableContext();
  return useMemo(() => {
    if (value instanceof ExpressionInstance) {
      return useBranchScope('instance').run(() => value.output$);
    }
    // `useCompiler` inside the arm that uses it — see `useExpressionValue`.
    return useBranchScope(isExpression(value) ? 'expr' : 'raw').run(() =>
      isExpression(value) ? useCompiler()<T>(value, context) : useMemo(() => of(value), [value]),
    );
  }, [value, context]);
}
