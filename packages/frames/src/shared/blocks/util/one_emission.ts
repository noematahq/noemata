import { Observable } from 'rxjs';
import type { OperatorFunction } from 'rxjs';
import { SecondEmissionError } from './one_emission_errors.ts';

/**
 * Passes the first emission through and errors with
 * {@link SecondEmissionError} on a second one. `first()` unsubscribes on
 * the value, which makes a later re-emission unobservable; this operator
 * keeps the source subscription open and never completes downstream on its
 * own, so a re-emission of a supposedly settled source errors the consumer.
 *
 * `source` names the guarded observable in the error message.
 */
export function oneEmission<T>(source: string): OperatorFunction<T, T> {
  return (observable) =>
    new Observable<T>((subscriber) => {
      let emitted = false;
      return observable.subscribe({
        next: (value) => {
          if (emitted) {
            subscriber.error(new SecondEmissionError(source));
            return;
          }
          emitted = true;
          subscriber.next(value);
        },
        error: (error) => subscriber.error(error),
        complete: () => subscriber.complete(),
      });
    });
}
