import { of } from 'rxjs';
import type { ElementFilterBar } from '@noemata/frames/shared/blocks/nodes/blocks/filter_bar/filter_bar_element.ts';
import type {
  BlockFilterBarInput,
  FilterBarFilter,
} from '@noemata/frames-schema/blocks/nodes/blocks/filter_bar/filter_bar_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import {
  currentOwnEntries,
  filterFromSQL,
  scopeFilterToTables,
  useFilterContext,
  type Filter,
  type FilterAPI,
  type FilterEntry,
  type FilterHandle,
} from '../../../runtime/filter_context.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { fullWidthBoundary } from '../inspectable/inspectable.ts';
import { useSearchSuggestions } from '../search/use_search_suggestions.ts';

/** Authored predefined filter → the runtime {@link Filter} shape. */
function toFilter(predefined: FilterBarFilter): Filter {
  return {
    ...filterFromSQL(predefined.expression),
    ...(predefined.label !== undefined && { label: predefined.label }),
    ...(predefined.disabled !== undefined && { disabled: predefined.disabled }),
  };
}

/**
 * Reducer for `@block/filter_bar`.
 *
 * The bar DISPLAYS the surrounding `FilterContext`'s entries — its own
 * seeds and additions alongside anything a sibling block registered —
 * and translates each edit into one handle-addressed write. Every edit
 * names a `FilterHandle` carried on the displayed entry, so the write
 * always hits the row the reader acted on even if a sibling reordered
 * the list between render and action; a handle whose entry was
 * concurrently removed no-ops rather than hitting a neighbour.
 *
 * Authored `filters` are seeded once per FilterAPI instance — and only
 * while the owned list is still empty, so a bar remount doesn't
 * duplicate seeds against a surviving context.
 *
 * Without a surrounding FilterContext the bar renders empty and every
 * edit silently no-ops (mirrors `@block/search`).
 */
export default createInspectableElementReducer<BlockFilterBarInput, ElementFilterBar>((props) => {
  const { placeholder, filters: predefined, size, table } = props;

  const filterAPI = useAsyncValue(useFilterContext());
  const { getSuggestions, validate, targetTables } = useSearchSuggestions({ table });

  // Seed before subscribing so the first emission includes predefined
  // filters. `useObservable` resolves synchronous emissions in the same
  // cycle; seeding in an effect would first emit an empty list. Seed each
  // FilterAPI once, and only when it has no filters, so remounts preserve
  // existing edits.
  const seededAPIRef = useRef<FilterAPI | undefined>(undefined);
  if (filterAPI && seededAPIRef.current !== filterAPI) {
    seededAPIRef.current = filterAPI;
    if (predefined && predefined.length > 0 && currentOwnEntries(filterAPI).length === 0) {
      for (const filter of predefined.map(toFilter)) {
        filterAPI.add(scopeFilterToTables(filter, targetTables));
      }
    }
  }

  const ownEntries$ = useMemo(
    () => (filterAPI ? filterAPI.ownEntries$ : of<FilterEntry[]>([])),
    [filterAPI],
  );
  const entries = useAsyncValue(useObservable(ownEntries$));

  // Apply the bar's target tables to each committed filter, matching the
  // autocomplete scope so every predicate resolves against those tables.
  const { onFilterAdd, onFilterUpdate, onFilterRemove } = useMemo(() => {
    const scoped = (filter: Filter): Filter => scopeFilterToTables(filter, targetTables);
    return {
      onFilterAdd: (filter: Filter) => {
        filterAPI?.add(scoped(filter));
      },
      onFilterUpdate: (handle: FilterHandle, filter: Filter) => {
        filterAPI?.update(handle, scoped(filter));
      },
      onFilterRemove: (handle: FilterHandle) => {
        filterAPI?.remove(handle);
      },
    };
  }, [filterAPI, targetTables]);

  return useMemo(
    () => ({
      '@element/filter_bar': {
        entries,
        onFilterAdd,
        onFilterUpdate,
        onFilterRemove,
        getSuggestions,
        validate,
        placeholder,
        ...(size !== undefined && { size }),
      },
    }),
    [
      entries,
      onFilterAdd,
      onFilterUpdate,
      onFilterRemove,
      getSuggestions,
      validate,
      placeholder,
      size,
    ],
  );
}, fullWidthBoundary);
