import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { contextFilterToFilter } from '@noemata/frames/shared/blocks/nodes/blocks/context/context_filter.ts';
import { type ContextFilter } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import {
  createFilterAPI,
  FILTER_CONTEXT_KEY,
  useFilterContext,
} from '../../../runtime/filter_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

/**
 * Build the `@block/context` extend entry that opens a fresh filter scope —
 * `_filter` bound to a {@link FilterAPI}. Returns `{}` (and creates no scope)
 * when `enabled` is `false`, so callers that only sometimes open a scope can
 * still call the hook unconditionally rather than gating it on a prop.
 *
 * A scope is a boundary, not a filter rewriter: what a filter applies to is the
 * filter's own `tables`, set where it is built.
 *
 * `inherit` decides whether the surrounding scope's filters flow in:
 *
 * - **`true`** — a nested scope over the SAME view (`@block/filter_context`).
 *   A filter's `tables` name identifiers this view defines, so it folds in
 *   exactly where it was meant to.
 * - **`false`** — a boundary onto a DIFFERENT view (`@block/frame`, and
 *   `@block/context`'s `frame` option). The host's filters name the host view's
 *   table identifiers, which the embedded view need not define at all;
 *   `levelSpec` rejects a filter scoped to a name its view doesn't
 *   have, so inheriting would make an embed's survival depend on its view
 *   happening to be a superset of the host's.
 *
 * `seed` registers authored filters as the scope's own entries, so a filter
 * bar inside the scope lists them and can edit or remove them.
 */
export function useFilterContextEntries(
  enabled: boolean,
  { inherit, seed }: { inherit: boolean; seed?: readonly ContextFilter[] },
): Record<string, Expression> {
  const parentFilterAPI = useAsyncValue(useFilterContext());

  return useMemo(() => {
    const entries: Record<string, Expression> = {};
    if (enabled) {
      const filterAPI = createFilterAPI(inherit ? { parent: parentFilterAPI } : {});
      for (const filter of seed ?? []) {
        filterAPI.add(contextFilterToFilter(filter));
      }
      entries[FILTER_CONTEXT_KEY] = expr('@expr/literal', filterAPI);
    }
    return entries;
  }, [enabled, inherit, parentFilterAPI, seed]);
}
