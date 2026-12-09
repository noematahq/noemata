import { fromEvent, map, takeUntil, type Observable } from 'rxjs';
import { BlockSuspendSignal } from '../blocks/runtime/engine_errors.ts';
import { deferSource } from '../blocks/runtime/expressions/expression_source.ts';
import type { Stages } from '../blocks/runtime/expressions/stages.ts';
import { oneEmission } from '../blocks/util/one_emission.ts';
import { PreviewStop } from './preview_stop.ts';

/** A host either propagates an effect failure or reports it and continues. */
export type EffectFailurePolicy = { propagate: true } | { report: (error: unknown) => void };

/**
 * Await one effect result without exposing it downstream, as a stage of
 * `stages`. Cancellation and suspension propagate. The stream fails when the
 * signal aborts before the result; `evaluate()` leaves that to the host,
 * which aborts with the same signal.
 */
export function runEffect(
  stages: Stages,
  execute: () => Observable<unknown>,
  options: { label: string; signal: AbortSignal; failure: EffectFailurePolicy },
): Observable<void> {
  const { signal, failure } = options;
  return stages.map(
    [
      deferSource(() => {
        signal.throwIfAborted();
        return execute();
      }),
    ],
    (): void => undefined,
    {
      guard: (source) =>
        source.pipe(
          takeUntil(fromEvent(signal, 'abort').pipe(map(() => signal.throwIfAborted()))),
          oneEmission(options.label),
        ),
      catchError: (error: unknown) => {
        signal.throwIfAborted();
        if (BlockSuspendSignal.is(error) || PreviewStop.is(error) || 'propagate' in failure) {
          throw error;
        }
        failure.report(error);
      },
    },
  );
}
