import { of } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import {
  type FieldFilterOperator,
  type FieldFilterRequest,
  type ScopedFieldFilterRequest,
} from '@noemata/frames-schema/blocks/field_filter.ts';
import {
  currentOwnEntries,
  useFilterContext,
  type Filter,
  type FilterAPI,
  type FilterEntry,
} from './filter_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';

/** Human-readable pill text (and dedupe key) for a field predicate. */
export function fieldFilterLabel(
  column: string,
  operator: FieldFilterOperator,
  value: unknown,
): string {
  const rendered = value === null || value === undefined ? 'null' : String(value);
  return `${column} ${operator === 'neq' ? '≠' : '='} ${rendered}`;
}

/**
 * Build the {@link Filter} for a field predicate — a `<column> = <value>` /
 * `<column> != <value>` node with the value bound as one typed parameter and the
 * column emitted via {@link q.uncached.ident} (so it resolves against view scalar bindings
 * through the CSE pipeline). Pure; the imperative add wraps it with dedupe + push.
 */
export function buildFieldFilter(request: FieldFilterRequest): Filter {
  const { column, value, operator, type = 'string', tables } = request;
  return {
    expression: q.uncached.binary(
      q.uncached.ident(column),
      operator === 'neq' ? { not_equal: {} } : { equal: {} },
      q.uncached.param(column, value, type),
    ),
    label: fieldFilterLabel(column, operator, value),
    ...(tables?.length ? { tables } : {}),
  };
}

/** Returns the field-filter request represented by `filter`, or `undefined` when it is not a field filter. */
export function readFieldFilter(filter: Filter): FieldFilterRequest | undefined {
  const { expression, tables } = filter;
  if (typeof expression !== 'object' || !('kind' in expression) || expression.kind !== 'binary') {
    return undefined;
  }
  const { left, operator, right } = expression.body;
  if (!(left.kind === 'identifier') || typeof left.body !== 'string' || !(right.kind === 'param')) {
    return undefined;
  }
  const kind = 'equal' in operator ? 'eq' : 'not_equal' in operator ? 'neq' : undefined;
  if (kind === undefined) {
    return undefined;
  }
  return {
    column: left.body,
    value: right.body.value,
    operator: kind,
    ...(right.body.type !== 'string' && { type: right.body.type }),
    ...(tables?.length ? { tables } : {}),
  };
}

/**
 * Toggle a field predicate in a {@link FilterAPI}: "on" means an enabled own
 * entry with this predicate's label exists, and toggling off removes that entry
 * by its handle. A disabled pill is "not active", so toggling adds a fresh
 * enabled filter alongside it rather than resurrecting it.
 */
export function toggleFieldFilter(filterAPI: FilterAPI, request: FieldFilterRequest): void {
  const filter = buildFieldFilter(request);
  const existing = currentOwnEntries(filterAPI).find(
    (entry) => entry.filter.label === filter.label && entry.filter.disabled !== true,
  );
  if (existing) {
    filterAPI.remove(existing.handle);
  } else {
    filterAPI.add(filter);
  }
}

/** Toggling a field predicate in the surrounding `FilterContext`. */
export interface FieldFilterAPI {
  /**
   * Add the predicate, or remove it when an identical one is already active —
   * so the action that added a filter also takes it back.
   */
  toggle(request: ScopedFieldFilterRequest): void;
  /**
   * Labels of the context's currently-active own filters, keyed by
   * {@link fieldFilterLabel}. Lets a caller show whether its predicate is on
   * (and label the action accordingly) without re-reading the context itself.
   */
  activeLabels: ReadonlySet<string>;
}

/**
 * Toggle a single field predicate in the surrounding `FilterContext`'s owned
 * list — the same list the filter bar shows as pills — or `undefined` when no
 * `FilterContext` is in scope (a headless / story render), so callers can hide
 * filter actions that would silently no-op.
 *
 * The predicate is built with the portable node builders (`q.uncached.ident` + `q.uncached.param`)
 * exactly like {@link import('./use_field_in_filter.ts').useFieldInFilter}, so a
 * value binds as one typed parameter and the column resolves through the view's
 * CSE pipeline. Unlike `useFieldInFilter` (a live subscription that re-registers
 * and tears down), this writes a normal owned pill the reader can also disable,
 * edit, or remove in the bar.
 *
 * Toggling works on the context's identity-keyed collection: "on" means an
 * enabled own entry with this predicate's label exists, and toggling off
 * removes that entry by its handle — so the menu takes back a pill regardless
 * of which contributor added it, and a bar edit (`update`) never strands the
 * toggle. `activeLabels` re-emits as entries change, so a caller re-renders
 * when its predicate is toggled from anywhere (the bar included).
 */
export function useFieldFilter(): FieldFilterAPI | undefined {
  const filterAPI = useAsyncValue(useFilterContext());

  const ownEntries$ = useMemo(
    () => (filterAPI ? filterAPI.ownEntries$ : of<FilterEntry[]>([])),
    [filterAPI],
  );
  const entries = useAsyncValue(useObservable(ownEntries$));

  // A disabled pill is "not active": re-adding its predicate should bring it
  // back as a fresh enabled filter rather than read as already-on.
  const activeLabels = useMemo(
    (): ReadonlySet<string> =>
      new Set(
        entries
          .map((entry) => entry.filter)
          .filter((filter) => filter.disabled !== true && filter.label !== undefined)
          .map((filter) => filter.label as string),
      ),
    [entries],
  );

  return useMemo(() => {
    if (!filterAPI) {
      return undefined;
    }
    return {
      activeLabels,
      toggle(request: ScopedFieldFilterRequest) {
        toggleFieldFilter(filterAPI, request);
      },
    };
  }, [filterAPI, activeLabels]);
}
