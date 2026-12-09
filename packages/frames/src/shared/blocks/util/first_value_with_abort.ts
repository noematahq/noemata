import { firstValueFrom, fromEvent, map, race, type Observable } from 'rxjs';
import { abortError } from '@noemata/std/abort.ts';

/**
 * The first value of `source$` as a promise that `signal` cancels: an abort
 * unsubscribes the source, so the work it started stops, and rejects with an
 * `AbortError`.
 */
export function firstValueWithAbort<T>(source$: Observable<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortError());
  }
  return firstValueFrom(
    race(
      source$,
      fromEvent(signal, 'abort').pipe(
        map((): T => {
          throw abortError();
        }),
      ),
    ),
  );
}
