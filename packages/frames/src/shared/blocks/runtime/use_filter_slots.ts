import { useAsyncValue } from './hooks/use_async_value.ts';
import { useEffect } from './hooks/use_effect.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useRef } from './hooks/use_ref.ts';
import {
  currentOwnEntries,
  useFilterContext,
  type Filter,
  type FilterHandle,
} from './filter_context.ts';

/**
 * Filters a block contributes under **named slots**: a slot holds at most one
 * live filter, and committing to it replaces whatever it held.
 *
 * This is the lifecycle a *dragged* control needs — each drag supersedes the
 * last, so the reader ends up with one pill per thing being dragged rather than
 * a pile. Contrast {@link import('./use_field_filter.ts').useFieldFilter}, whose
 * toggle is what a *clicked* control needs: the same click takes its filter back
 * off. Neither is about what the predicate says, so a slot takes a built
 * `Filter` — a brushed value range today
 * ({@link import('./range_filter.ts').buildRangeFilter}), an `IN` over brushed
 * categories tomorrow, with no new API.
 */
export interface FilterSlots {
  /** Register the filter this slot owns, replacing the one it held. */
  commit(key: string, filter: Filter): void;
  /** Empty the slot — the control is no longer contributing (a cleared bar, an empty selection). */
  clear(key: string): void;
}

/**
 * Contribute filters under named slots to the surrounding `FilterContext`, or
 * `undefined` when there is none in scope (a headless / story render) so
 * callers can hide affordances that would silently no-op.
 *
 * A slot's entry lives as long as the caller stays mounted against a given
 * context — an unmount (or a change of the surrounding context) retires every
 * slot, so a remount can't strand them. A commit edits its entry **in place**
 * when it is still registered, and adds a fresh one when it isn't (the filter
 * bar can remove the pill out from under us) — one write either way, because
 * every write re-emits `allFilters$` and so re-compiles and re-runs every query
 * in the frame.
 */
export function useFilterSlots(): FilterSlots | undefined {
  const filterAPI = useAsyncValue(useFilterContext());
  const handles = useRef(new Map<string, FilterHandle>());

  useEffect(() => {
    const registered = handles.current;
    return () => {
      for (const handle of registered.values()) {
        filterAPI?.remove(handle);
      }
      registered.clear();
    };
  }, [filterAPI]);

  return useMemo(() => {
    if (!filterAPI) {
      return undefined;
    }
    /** The slot's entry, if it is still registered — the bar can have removed it. */
    const liveHandle = (key: string): FilterHandle | undefined => {
      const previous = handles.current.get(key);
      if (previous === undefined) {
        return undefined;
      }
      const live = currentOwnEntries(filterAPI).some((entry) => entry.handle === previous);
      if (!live) {
        handles.current.delete(key);
      }
      return live ? previous : undefined;
    };

    return {
      commit(key: string, filter: Filter) {
        const previous = liveHandle(key);
        if (previous !== undefined) {
          filterAPI.update(previous, filter);
          return;
        }
        handles.current.set(key, filterAPI.add(filter));
      },
      clear(key: string) {
        const previous = liveHandle(key);
        if (previous !== undefined) {
          filterAPI.remove(previous);
        }
        handles.current.delete(key);
      },
    };
  }, [filterAPI]);
}
