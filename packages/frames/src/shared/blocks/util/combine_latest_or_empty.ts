import { combineLatest, of, type Observable } from 'rxjs';

/**
 * `combineLatest` over a fan-out that may legitimately be empty.
 *
 * RxJS's `combineLatest([])` completes without ever emitting, so a reducer that
 * fans out one stream per item — per column, per row, per mark — silently hangs
 * on the empty case: the element it feeds stays `loading` until the settle
 * timeout instead of rendering its empty state. Emit `[]` instead.
 */
export function combineLatestOrEmpty<T>(sources: readonly Observable<T>[]): Observable<T[]> {
  return sources.length === 0 ? of<T[]>([]) : combineLatest(sources);
}
