import { map, type Observable } from 'rxjs';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';
import { combineLatestOrEmpty } from '../../util/combine_latest_or_empty.ts';
import type {
  CollectedExpression,
  Reconstruct,
} from '../../nodes/expressions/resolve/walk_embedded_expressions.ts';
import { collectEmbeddedExpressions } from '../../nodes/expressions/resolve/walk_embedded_expressions.ts';
import { useReadableContext } from './use_readable_context.ts';
import { useAsyncValue } from './use_async_value.ts';
import { useCompiledExpressions } from './use_compiled_expressions.ts';
import { useMemo } from './use_memo.ts';
import { useObservable } from './use_observable.ts';

/**
 * Lift every `@expr/*` under `value` out for resolution, returning the closure
 * that rebuilds that subtree from the resolved values. `path` names the position
 * — it is what an error is attributed to, so make it something an author can
 * find (`1.color`, `0.2.title`).
 */
export type ExpressionCollector = (value: unknown, path: string) => Reconstruct;

/**
 * Resolve an arbitrary set of embedded expressions and rebuild a value from
 * them, suspending until every one has a present value.
 *
 * For reducers whose props feed something with no compiler behind it — SQL text
 * the block compiles into a query, a column name it reads off a table, an
 * element prop. `useExpressionValue` covers a *fixed* set of slots; this covers
 * the case where how many expressions there are is a function of the authored
 * JSON, since a path-keyed `compile` cannot shift a hook sequence the way a
 * per-slot hook in a loop would.
 *
 * `build` is called with a collector, walks whatever positions the caller wants
 * resolved, and returns the rebuild closure. The walk runs inside a `useMemo`
 * over `deps`, so an unchanged input neither re-walks nor re-subscribes.
 *
 * Suspending (rather than returning a partial value) is the point: a caller
 * gets either fully-literal props or no props at all, so an unresolved
 * expression cannot reach a consumer that would have to interpret it.
 */
export function useResolvedExpressions<T>(
  build: (collect: ExpressionCollector) => (resolved: ReadonlyArray<unknown>) => T,
  deps: unknown[],
): T {
  // The walk is pure — it lifts the expressions out and returns the closure that
  // rebuilds the value once they resolve.
  const plan = useMemo(() => {
    const expressions: CollectedExpression[] = [];
    const rebuild = build((value, path) => collectEmbeddedExpressions(value, path, expressions));
    return { expressions, rebuild };
  }, deps);

  // `useCompiledExpressions` owns the scope keying and the path attribution: one
  // child scope per expression, reset when the expression at that position
  // changes identity, so a shifted position never inherits its neighbour's
  // instance state.
  const compiled = useCompiledExpressions(plan.expressions, [plan], useReadableContext());

  const resolved$ = useMemo(
    (): Observable<T> =>
      combineLatestOrEmpty(compiled).pipe(map(plan.rebuild), abortableShareReplay()),
    [compiled, plan],
  );

  return useAsyncValue(useObservable(resolved$));
}

/**
 * Collect a rebuilder for each of `keys` present on `source`, prefixing each
 * path so it stays unique within the plan. Paired with {@link applyRebuilt} —
 * together they are the collect-then-rebuild half every caller needs.
 */
export function collectKeys<T extends object>(
  collect: ExpressionCollector,
  source: T,
  keys: readonly (keyof T & string)[],
  pathPrefix = '',
): Array<readonly [string, Reconstruct]> {
  return keys.flatMap((key) =>
    source[key] === undefined ? [] : [[key, collect(source[key], `${pathPrefix}${key}`)] as const],
  );
}

/** Apply {@link collectKeys}' rebuilders over a shallow copy of `source`. */
export function applyRebuilt(
  source: object,
  rebuilders: ReadonlyArray<readonly [string, Reconstruct]>,
  resolved: ReadonlyArray<unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...source };
  for (const [key, rebuild] of rebuilders) {
    out[key] = rebuild(resolved);
  }
  return out;
}

/**
 * `T` with the named keys narrowed to the literal `R` they resolve to,
 * preserving each key's optionality.
 *
 * Stated rather than inferred: `Expressible<X>` is the union `Expression<X> | X`,
 * which `infer` cannot un-apply. Declaring the resolved shape is what makes the
 * compiler enumerate the consumers that must be given resolved props — the same
 * arrangement `ResolvedPlotScales` uses for a plot's scales.
 */
export type ResolvedFields<T, K extends keyof T, R> = Omit<T, K> & {
  [P in K]: undefined extends T[P] ? R | undefined : R;
};

/**
 * {@link useResolvedExpressions} over a flat props bag: every expression under
 * the named keys is substituted, and the rest of the object passes through
 * untouched. The keys are the positions whose authored value the block has to
 * read as data (a column name, SQL text) rather than hand on.
 *
 * `R` is supplied by the caller as the {@link ResolvedFields} shape of its own
 * input; the one cast is here, at the single point where a resolved bag is
 * produced, so every consumer downstream is checked against it.
 */
export function useResolvedFields<R extends object, T extends object = R>(
  input: T,
  keys: readonly (keyof T & string)[],
): R {
  return useResolvedExpressions(
    (collect) => {
      const rebuilders = collectKeys(collect, input, keys);
      return (resolved) => applyRebuilt(input, rebuilders, resolved) as R;
    },
    [input, keys],
  );
}
