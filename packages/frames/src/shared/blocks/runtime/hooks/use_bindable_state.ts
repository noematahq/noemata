import { BehaviorSubject, type Observable } from 'rxjs';
import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { useReadableContext } from './use_readable_context.ts';
import { useAsyncValue } from './use_async_value.ts';
import { useCompiler } from './use_compiler.ts';
import { useMemo } from './use_memo.ts';
import { useObservable } from './use_observable.ts';
import { createStateSetter, type StateSetter } from './use_state.ts';

/**
 * `[value$, setter?]` for a bindable prop — the resolved value *stream*
 * plus an optional writer. `setter` is `undefined` exactly when the
 * binding is read-only (the resolved expression isn't a writable
 * `BehaviorSubject`).
 */
export type BindableSubject<T> = [value$: Observable<T>, setter: StateSetter<T> | undefined];

/**
 * `[value, setter?]` for a bindable control prop — the resolved value
 * *snapshot* plus an optional writer. `U` is the snapshot type: `T` when a
 * `fallbackSeed` guarantees a value, `T | undefined` otherwise.
 */
export type BindableState<T, U extends T | undefined = T | undefined> = [
  value: U,
  setter: StateSetter<T, U> | undefined,
];

/**
 * Resolve an `Expressible` binding to `[value$, setter?]`.
 *
 * - **omitted** → defaults to in-memory `@expr/state(fallbackSeed)` (writable);
 * - **a literal** → read-only (`@expr/literal`, never a `Subject`);
 * - **an expression resolving to a writable `BehaviorSubject`**
 *   (`@expr/state` / `@expr/context_state` / `@expr/raw(subject)`) → read+write;
 * - **an expression resolving to a computed value** → read-only.
 *
 * Exposes the value *stream* (not a snapshot), so a block whose reactive
 * pipeline subscribes to the binding (e.g. `@block/table`'s sort/pagination
 * queries via `combineLatest`) gets one stable observable identity across
 * changes. For the common "snapshot value + setter" case, use
 * {@link useBindableState}, which builds on this.
 */
export function useBindableSubject$<T>(
  input: BindableInput<T> | undefined,
  fallbackSeed?: T,
): BindableSubject<T> {
  const compilationContext = useReadableContext();
  const compile = useCompiler();

  const expression = useMemo(
    () =>
      input === undefined ? expr('@expr/state', { defaults: fallbackSeed }) : asExpression(input),
    [input, fallbackSeed],
  );

  const compiled$ = compile<T>(expression, compilationContext);

  const setter = useMemo<StateSetter<T> | undefined>(() => {
    if (compiled$ instanceof BehaviorSubject) {
      const subject$ = compiled$ as BehaviorSubject<T | undefined>;
      return createStateSetter<T, T | undefined>(
        () => subject$.value,
        (next) => subject$.next(next),
      );
    }
    return undefined;
  }, [compiled$]);

  return [compiled$, setter];
}

/**
 * Resolve an `Expressible` control prop to `[value, setter?]`.
 *
 * This is the convergence target for control state: a prop takes an
 * `Expressible`, writability follows from whether it resolves to a
 * `Subject`, and an omitted prop is local in-memory state. `setter` is
 * `undefined` exactly when the binding is read-only — the single signal a
 * control uses to hide or disable its write affordance. For write-only
 * output sinks that must always be writable (e.g. `@block/pagination`'s
 * `displayed`), use `useSubjectExpression$` instead.
 *
 * Passing a `fallbackSeed` narrows the snapshot to `T` (no `undefined`): an
 * omitted prop defaults to `@expr/state(fallbackSeed)`, so a value is always
 * present.
 */
export function useBindableState<T>(
  input: BindableInput<T> | undefined,
  fallbackSeed: T,
): BindableState<T, T>;
export function useBindableState<T>(
  input: BindableInput<T> | undefined,
  fallbackSeed?: T,
): BindableState<T, T | undefined>;
export function useBindableState<T>(
  input: BindableInput<T> | undefined,
  fallbackSeed?: T,
): BindableState<T, T | undefined> {
  const [value$, setter] = useBindableSubject$<T>(input, fallbackSeed);
  // The resolved binding can hold `undefined` (an unseeded `@expr/state`, or an
  // external subject holding `undefined`) despite the `T` stream type, so fall
  // back to the seed — a `fallbackSeed` then guarantees a value (the narrowing).
  const resolved = useAsyncValue(useObservable(value$)) as T | undefined;
  const value = resolved ?? fallbackSeed;
  return [value, setter];
}
