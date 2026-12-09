import { BehaviorSubject, Observable } from 'rxjs';

/**
 * Creates a source that replays `value` and counts subscriptions. Tests can
 * assert how often an expression subscribes to a context source.
 */
export function countedSource<T>(value: T): {
  source$: Observable<T>;
  value$: BehaviorSubject<T>;
  subscriptions: () => number;
} {
  const value$ = new BehaviorSubject(value);
  let subscriptions = 0;
  const source$ = new Observable<T>((subscriber) => {
    subscriptions++;
    return value$.subscribe(subscriber);
  });
  return { source$, value$, subscriptions: () => subscriptions };
}
