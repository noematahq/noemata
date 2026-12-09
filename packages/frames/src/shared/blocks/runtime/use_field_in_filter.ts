import { type Observable, map, of, startWith, switchMap } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import { frameTableColumns$, tablesCarrying } from '../../db/view_table_columns.ts';
import { useFrameRuntime } from './db_runtime_context.ts';
import type { Filter } from './filter_context.ts';
import { pending, resolved } from './async_value.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useEffect } from './hooks/use_effect.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useFilterSlots } from './use_filter_slots.ts';

/**
 * The `<field> IN (…)` predicate for a **non-empty** selection — an empty one
 * has no predicate (`IN ()` doesn't parse), so callers register nothing, or
 * clear the slot they were holding.
 *
 * Values expand to one scalar `string` parameter each —
 * `<field> IN ({v0:String}, {v1:String}, …)` — rather than binding a single
 * `Array(String)` parameter. Array-typed query parameters are a ClickHouse-only
 * feature; DuckDB binds primitives only and Doris (MySQL wire protocol) has no
 * array parameter type, so both require an expanded placeholder list. The
 * scalar `string` logical type is the portable representation. `field` is a
 * column identifier (the autocomplete contract treats it as
 * `{field:Identifier}`), so it is emitted via `q.uncached.ident` to defer dialect
 * quoting rather than splicing raw SQL.
 *
 * The `label` names the field *and* its selection, because the filter bar
 * renders a node-built predicate as a read-only pill — it has no SQL text to
 * fall back on, so the label is all the reader gets.
 */
export function buildFieldInFilter(
  field: string,
  values: readonly string[],
  tables?: string[],
): Filter {
  if (values.length === 0) {
    throw new Error(`buildFieldInFilter: "${field}" has no values — an empty IN list is not SQL.`);
  }
  return {
    expression: q.uncached.in(q.uncached.ident(field), {
      values: {
        expressions: values.map((value, index) =>
          q.uncached.param(`${field}_${index}`, value, 'string'),
        ),
      },
    }),
    label: `${field}: ${values.join(', ')}`,
    ...(tables?.length ? { tables } : {}),
  };
}

/**
 * Register the current selection of a single field with the surrounding
 * `FilterContext` as a `<field> IN (…)` predicate, following the selection and
 * tearing down on unmount. Falls back to a no-op when no `FilterContext` is in
 * scope.
 *
 * The predicate's table scope is **derived** from which view tables actually
 * resolve `field` ({@link tablesCarrying}), because an unscoped filter is folded
 * into every view table's WHERE — and a combined view holds tables with disjoint
 * columns (`ServiceName` exists on `otel_traces`, not on a `system.parts` table
 * the same view contributes), so an unscoped predicate throws
 * `UNKNOWN_IDENTIFIER` there. `options.tables` overrides the derivation for an
 * author who wants to narrow further.
 *
 * Non-empty selections suspend the owning block until their table scope resolves
 * and the predicate is committed. Empty selections clear the predicate without
 * reading schemas. Clearing or replacing a selection cancels its pending lookup.
 *
 * Shared by `@block/field_filter` (combobox) and `@block/facet` (inline list)
 * so both contribute an identical, portable predicate.
 */
export function useFieldInFilter(
  field: string,
  selected$: Observable<string[]>,
  options: { tables?: string[] } = {},
): void {
  const { tables } = options;

  // The field is the slot: the selection supersedes itself, and clearing it
  // empties the slot rather than leaving a stale predicate. Editing in place
  // keeps this a pure contributor — the slot names only our own entry, so a
  // selection change can never disturb a filter someone else registered.
  const slots = useFilterSlots();
  const frameRuntime = useFrameRuntime();

  // Stable dep for the optional table scope so the effect doesn't re-subscribe
  // when the caller passes a fresh-but-equal array each render.
  const tablesKey = tables?.join(',') ?? '';

  const scope$ = useMemo(() => {
    if (tables?.length) {
      return of(tables);
    }
    return frameTableColumns$(frameRuntime).pipe(
      map((byTable) => tablesCarrying(byTable, [field])),
    );
  }, [frameRuntime, field, tablesKey]);

  // Clear the old slot before subscribing to a replacement field or scope.
  useEffect(() => () => slots?.clear(field), [slots, field, selected$, scope$]);

  const application$ = useMemo(() => {
    if (!slots) {
      return of(resolved(undefined));
    }
    return selected$.pipe(
      switchMap((values) => {
        if (values.length === 0) {
          slots.clear(field);
          return of(resolved(undefined));
        }
        return scope$.pipe(
          map((scope) => {
            if (scope.length === 0 && frameRuntime.frame.view.lowered.relations.size > 0) {
              slots.clear(field);
            } else {
              slots.commit(field, buildFieldInFilter(field, values, scope));
            }
            return resolved(undefined);
          }),
          startWith(pending<void>()),
        );
      }),
    );
  }, [slots, field, selected$, scope$, frameRuntime]);

  const application = useAsyncValue(useObservable(application$));
  useAsyncValue(application);
}
