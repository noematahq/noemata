import {
  EMPTY,
  catchError,
  distinctUntilChanged,
  map,
  skip,
  switchMap,
  type Observable,
} from 'rxjs';
import { ErrorRecoveryContext } from '../error_recovery_context.ts';
import { useEffect } from './use_effect.ts';
import { useReadableContext } from './use_readable_context.ts';

/**
 * Retry the engine's errored nodes whenever `signal$` emits a new value.
 *
 * Called by whoever *publishes* an ambient query input — the timerange and the
 * filter set — because a block that failed on one has no way to learn it
 * changed (see {@link ErrorRecoverySource}). Watching the published value rather
 * than hooking each writer is deliberate: a timerange moves from the picker, a
 * crosshair brush commit, URL state and the host, and all of them land here.
 *
 * Pass `null` when this scope publishes no such input, so the hook stays
 * unconditional and the hook count is stable.
 *
 * The value at subscribe time is the baseline — only a later, *different* value
 * is an input change worth retrying on.
 */
export function useResetErroredNodesOn(signal$: Observable<unknown> | null): void {
  const context = useReadableContext();

  useEffect(() => {
    if (!signal$ || !context.has(ErrorRecoveryContext)) {
      return;
    }
    const subscription = context
      .value$(ErrorRecoveryContext)
      .pipe(
        switchMap((recovery) =>
          signal$.pipe(
            // Distinct BEFORE skip: the value at subscribe time is the
            // baseline, so an idempotent re-publish of it is not a change. The
            // other order lets a repeat of the baseline through, because the
            // baseline is consumed before `distinctUntilChanged` ever sees it.
            distinctUntilChanged(),
            skip(1),
            map(() => recovery),
          ),
        ),
        // A signal that fails cannot heal anything, and these run over
        // author-controlled expressions — an `_filter` bound to something that
        // is not a `FilterAPI`, a `_timerange` bound to a failing query. Give
        // up on recovery for this scope rather than escaping as an unhandled
        // rxjs error.
        catchError(() => EMPTY),
      )
      .subscribe((recovery) => {
        recovery.resetErroredNodes();
      });
    return () => subscription.unsubscribe();
  }, [signal$, context]);
}
