import type { Observable } from 'rxjs';
import { BehaviorSubject, combineLatest, map, of } from 'rxjs';
import { isQueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { DBQueryFilter } from '../../db/frame_runtime.ts';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import type { ContextKeyLike } from './context/context_key.ts';
import { useOptionalContext } from './hooks/use_context.ts';

/**
 * A single filter contributed via `FilterContext.add`. Carries the
 * same shape as {@link DBQueryFilter} (the SQL boundary type) plus an
 * optional human-readable label for UI display (e.g. chips). Stripped
 * down to {@link DBQueryFilter} when the surrounding query forwards
 * filters into its compile (`ViewCompileOptions.filters`).
 */
export interface Filter extends DBQueryFilter {
  label?: string;
  /**
   * Temporarily excluded from queries while staying registered — the
   * filter bar keeps a disabled filter visible (subdued) so the user
   * can re-enable it without retyping. Dropped at the query boundary
   * (`queryFilters$`), so `allFilters$` consumers still see it.
   */
  disabled?: boolean;
}

/**
 * The filter's SQL text — a string expression or the `sql` of an SQL
 * fragment; `''` for node-built expressions (e.g. a `@block/field_filter`
 * registration), which have no flat SQL form.
 */
export function filterSQL(filter: Filter): string {
  return isQueryFragment(filter.expression) ? toFragmentObject(filter.expression).sql : '';
}

/**
 * A user-typed predicate as a {@link Filter}: the text is both the
 * expression and the default label. The single construction path for
 * the search bar and filter bar commit flows.
 */
export function filterFromSQL(sql: string): Filter {
  return { expression: { sql, parameters: {} }, label: sql };
}

/**
 * Tag a filter with the tables it applies to. An EMPTY scope is left off
 * entirely: `levelSpec` reads `tables: []` as "apply to none of them",
 * which would silently disable the filter, whereas an absent `tables` is the
 * "every table in scope" default the caller means when it knows of none.
 */
export function scopeFilterToTables(filter: Filter, tables: readonly string[]): Filter {
  return tables.length > 0 ? { ...filter, tables: [...tables] } : filter;
}

const FILTER_HANDLE = Symbol('FilterHandle');

/**
 * Opaque identity for one filter registered with a {@link FilterAPI},
 * minted by `add` and valid for exactly as long as its entry exists.
 *
 * Identity deliberately lives OUTSIDE the {@link Filter} it names: a
 * handle survives `update`, so editing a filter's content (the bar
 * flipping `disabled`, or rewriting the predicate) leaves the original
 * contributor's handle able to find — and remove — its own entry.
 * Hanging identity on the filter object instead would tie it to the
 * content, which is what stranded handles in the first place, and would
 * leak runtime bookkeeping into the filters a query compiles with.
 */
export interface FilterHandle {
  readonly [FILTER_HANDLE]: true;
}

/** One registered filter: its stable identity plus current content. */
export interface FilterEntry {
  readonly handle: FilterHandle;
  readonly filter: Filter;
}

/**
 * A collection of filters keyed by opaque identity.
 *
 * Every write names exactly ONE entry — there is deliberately no
 * "replace the whole list" verb. That is the invariant that keeps
 * contributors from clobbering each other: a block that registers a
 * filter can only ever affect the entry it holds a handle for, and a
 * write-only contributor (`@block/search`) cannot wipe filters it never
 * registered. The filter bar edits other blocks' entries too, but only
 * by naming the handle it is currently displaying.
 */
export interface FilterAPI {
  /** Register a filter and return its handle. */
  add(filter: Filter): FilterHandle;
  /**
   * Replace an entry's content in place, keeping its handle and its
   * position in the list. A no-op when the entry is already gone, so a
   * late edit never resurrects a removed filter.
   *
   * The filter bar is the consumer this exists for — it is the reader's
   * direct-manipulation surface, and toggling `disabled` or rewriting a
   * predicate must not re-mint the entry underneath its contributor.
   */
  update(handle: FilterHandle, filter: Filter): void;
  /** Drop an entry. Idempotent — removing an already-removed entry no-ops. */
  remove(handle: FilterHandle): void;
  /** This API's own entries, in registration order. */
  readonly ownEntries$: Observable<FilterEntry[]>;
  /**
   * Every filter in scope — this API's own entries appended to the parent
   * chain's, each passed through untouched. A scope is a boundary, not a
   * rewriter: which tables a filter applies to is set where it is built.
   */
  readonly allFilters$: Observable<Filter[]>;
}

export const FILTER_CONTEXT_KEY = '_filter';
/** @alias */
export const FilterContext: ContextKeyLike<FilterAPI> = FILTER_CONTEXT_KEY;

export function useFilterContext() {
  return useOptionalContext(FilterContext);
}

/**
 * Synchronously read a {@link FilterAPI}'s own entries. `ownEntries$`
 * replays its latest value, so a subscribe/unsubscribe pair reads it without
 * waiting — used by the filter bar (resolving a displayed row's position back
 * to its handle) and by imperative toggles that dedupe against the current
 * list in one tick.
 */
export function currentOwnEntries(api: FilterAPI): FilterEntry[] {
  let current: FilterEntry[] = [];
  api.ownEntries$
    .subscribe((entries) => {
      current = entries;
    })
    .unsubscribe();
  return current;
}

/** Returns the current filters in `api`'s scope, including filters from parent scopes. */
export function currentFilters(api: FilterAPI): Filter[] {
  let current: Filter[] = [];
  api.allFilters$
    .subscribe((filters) => {
      current = filters;
    })
    .unsubscribe();
  return current;
}

export function createFilterAPI({ parent }: { parent?: FilterAPI }): FilterAPI {
  const entries$ = new BehaviorSubject<FilterEntry[]>([]);

  const ownEntries$ = entries$.asObservable().pipe(abortableShareReplay());

  const allFilters$ = combineLatest([parent ? parent.allFilters$ : of([]), ownEntries$]).pipe(
    map(([parentFilters, ownEntries]) => {
      return parentFilters.concat(ownEntries.map((entry) => entry.filter));
    }),
    abortableShareReplay(),
  );

  return {
    ownEntries$,
    allFilters$,
    add(filter) {
      const handle: FilterHandle = { [FILTER_HANDLE]: true };
      entries$.next(entries$.value.concat({ handle, filter }));
      return handle;
    },
    update(handle, filter) {
      const current = entries$.value;
      const index = current.findIndex((entry) => entry.handle === handle);
      if (index === -1) {
        return;
      }
      const next = current.slice();
      next[index] = { handle, filter };
      entries$.next(next);
    },
    remove(handle) {
      const current = entries$.value;
      const next = current.filter((entry) => entry.handle !== handle);
      if (next.length !== current.length) {
        entries$.next(next);
      }
    },
  };
}
