import { Observable } from 'rxjs';
import { SETTLED_ABORT_REASON } from '@noemata/std/abort.ts';
import { isPromise } from '@noemata/std/is_promise.ts';

/**
 * Runs signal-cancellable work as a single-value observable. Direct values emit
 * synchronously; promises emit when resolved. Lets `switchMap` cancel a
 * superseded operation's in-flight work (e.g. an engine query whose inputs
 * changed). An error after abort is swallowed — the result is no longer wanted.
 *
 * The signal aborts when the subscription ends, including after completion or
 * error, so registered abort listeners run. Settled work aborts with
 * {@link SETTLED_ABORT_REASON}. Unsubscribing while work is pending aborts with
 * a new `DOMException`.
 */
export function runAbortable<T>(work: (signal: AbortSignal) => T | Promise<T>): Observable<T> {
  return new Observable<T>((subscriber) => {
    const controller = new AbortController();
    let settled = false;
    const complete = (value: T) => {
      settled = true;
      subscriber.next(value);
      subscriber.complete();
    };
    const fail = (error: unknown) => {
      if (!controller.signal.aborted) {
        settled = true;
        subscriber.error(error);
      }
    };
    try {
      const result = work(controller.signal);
      if (isPromise(result)) {
        (result as Promise<T>).then(complete, fail);
      } else {
        complete(result);
      }
    } catch (error) {
      fail(error);
    }
    // `abort(undefined)` constructs a new `DOMException`, as `abort()` does.
    return () => controller.abort(settled ? SETTLED_ABORT_REASON : undefined);
  });
}
