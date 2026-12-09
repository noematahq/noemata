import type { ElementSearch } from '@noemata/frames/shared/blocks/nodes/blocks/search/search_element.ts';
import type { BlockSearchInput } from '@noemata/frames-schema/blocks/nodes/blocks/search/search_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { scopeFilterToTables, type Filter } from '../../../runtime/filter_context.ts';
import { useFilterSlots } from '../../../runtime/use_filter_slots.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { fullWidthBoundary } from '../inspectable/inspectable.ts';
import { useSearchSuggestions } from './use_search_suggestions.ts';

/** The bar's single slot — its own key, so a sibling's filters are untouched. */
const SEARCH_SLOT = 'search';

/**
 * Reducer for `@block/search`.
 *
 * Write-only: the bar emits its committed filter via `onFilterChange`,
 * which registers it with the surrounding `FilterContext` (or no-ops
 * when there's no context). It does NOT read the context's entries —
 * the bar is a typing surface, not a display surface.
 *
 * The bar holds one {@link useFilterSlots} slot, so a commit only ever
 * replaces the bar's own filter — a facet selection or a filter-bar pill
 * registered by a sibling survives both a re-commit and an empty-Enter
 * clear — and an unmount (or a change of the surrounding context) retires
 * it rather than stranding an entry the reader can't clear.
 *
 * A committed filter is scoped to the bar's target tables — the authored
 * `table` alone, or every view table when unscoped. Suggestions are the
 * intersection over that same set, so the predicate resolves against each of
 * them, and naming them explicitly keeps it off any table outside the bar's
 * scope (an embedded frame's view, say).
 *
 * The suggestion + validation callbacks come from
 * {@link useSearchSuggestions}, shared with `@block/filter_bar`.
 */
export default createInspectableElementReducer<BlockSearchInput, ElementSearch>(
  ({ placeholder, table }) => {
    const slots = useFilterSlots();
    const { getSuggestions, validate, targetTables } = useSearchSuggestions({ table });

    const onFilterChange = useMemo(
      () => (next: Filter | undefined) => {
        if (!slots) {
          return;
        }
        if (next) {
          slots.commit(SEARCH_SLOT, scopeFilterToTables(next, targetTables));
        } else {
          slots.clear(SEARCH_SLOT);
        }
      },
      [slots, targetTables],
    );

    return useMemo(
      () => ({
        '@element/search': {
          onFilterChange,
          getSuggestions,
          validate,
          placeholder,
        },
      }),
      [onFilterChange, getSuggestions, validate, placeholder],
    );
  },
  fullWidthBoundary,
);
