import type { Observable } from 'rxjs';
import { useAsyncValue } from './use_async_value.ts';
import { useObservable } from './use_observable.ts';

/**
 * Read an Observable's current value synchronously. Sugar for
 * `useAsyncValue(useObservable(value$))` — assumes the source emits
 * synchronously on subscribe (a `BehaviorSubject`/`ReplaySubject(1)` or
 * `of(...)`), so the value is always resolved on the first render rather than
 * passing through a pending `AsyncValue`.
 */
export function useObservableSync<T>(value: Observable<T>): T {
  return useAsyncValue(useObservable(value));
}
