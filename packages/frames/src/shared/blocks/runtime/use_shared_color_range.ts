import { of, type Observable } from 'rxjs';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import {
  projectSharedColorRange,
  sharedColorScaleKey,
  useColorScaleContext,
  type SharableColorScale,
} from './color_scale_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useEffect } from './hooks/use_effect.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';

/**
 * Resolve a chart's colour scale against the frame-shared assignment: register
 * the distinct values it colours by, then project its own subset onto their
 * ranks in the sorted union, giving the explicit `{ domain, range }` both render
 * paths already honour.
 *
 * Returns `undefined` — meaning "colour yourself" — when the scale doesn't opt
 * in (see {@link sharedColorScaleKey}), when no coordinator is in scope (a
 * headless / story render), or before the assignment settles.
 *
 * This owns the whole sharing contract, so a chart family only supplies the
 * values it colours by. Registration mirrors
 * {@link import('./use_field_in_filter.ts').useFieldInFilter}: a live
 * subscription whose handle names only its own entry, torn down on unmount. It
 * `update`s in place rather than re-adding, so a data refresh never momentarily
 * drops this chart's values from the union.
 */
export function useSharedColorRange(
  scale: SharableColorScale | undefined,
  values$: Observable<readonly string[]>,
): { domain: string[]; range: string[] } | undefined {
  const api = useAsyncValue(useColorScaleContext());
  const shareKey = sharedColorScaleKey(scale);

  // One multicast of the caller's extraction, so registering and projecting
  // don't each re-scan the chart's data.
  const shared$ = useMemo(() => values$.pipe(abortableShareReplay()), [values$]);
  const values = useAsyncValue(useObservable(shared$));

  useEffect(() => {
    if (!api || shareKey === undefined) {
      return;
    }
    // Registered empty up front so the subscription only ever `update`s — the
    // empty entry contributes nothing to the union, so it notifies no one.
    const handle = api.add(shareKey, []);
    const sub = shared$.subscribe((next) => api.update(handle, next));
    return () => {
      sub.unsubscribe();
      api.remove(handle);
    };
  }, [api, shareKey, shared$]);

  const assignment$ = useMemo(
    () => (api && shareKey !== undefined ? api.assignment$(shareKey) : of(undefined)),
    [api, shareKey],
  );
  const assignment = useAsyncValue(useObservable(assignment$));

  return useMemo(() => {
    if (shareKey === undefined || !assignment) {
      return undefined;
    }
    const projected = projectSharedColorRange(values, assignment);
    return projected.domain.length > 0 ? projected : undefined;
  }, [shareKey, assignment, values]);
}
