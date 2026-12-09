import { of } from 'rxjs';
import type { DataType } from '@uwdata/flechette';
import { columnParamType } from '@noemata/table/column_param_type.ts';
import type { FieldFilterTarget } from '@noemata/frames-schema/blocks/field_filter.ts';
import {
  EMPTY_VIEW_TABLE_COLUMNS,
  frameTableColumns$,
  tablesCarrying,
  type ViewTableColumns,
} from '../../db/view_table_columns.ts';
import { useState } from './hooks/use_state.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useFrameRuntime } from './db_runtime_context.ts';
import { useObservable } from './hooks/use_observable.ts';

/** Resolves metadata only while the caller needs filter actions. */
export function useViewTableColumns(): ViewTableColumns {
  const state = useColumns(true);
  return state.state === 'resolved' ? state.value : EMPTY_VIEW_TABLE_COLUMNS;
}

function useColumns(enabled: boolean) {
  const runtime = useFrameRuntime();
  const columns$ = useMemo(
    () => (enabled ? frameTableColumns$(runtime) : of(EMPTY_VIEW_TABLE_COLUMNS)),
    [runtime, enabled],
  );
  return useObservable(columns$);
}

/** Keeps filter actions unavailable until an open menu has resolved their table scope. */
export function useLazyViewTableColumns(available: boolean) {
  const [open, onOpenChange] = useState(false);
  const state = useColumns(available && open);
  return {
    columns: state.state === 'resolved' ? state.value : EMPTY_VIEW_TABLE_COLUMNS,
    pending: available && (!open || state.state === 'pending'),
    onOpenChange,
  };
}

/**
 * The frame filter target a legend item's `column = value` filter uses, or
 * `undefined` when none is offered. The legend has no other type gate, so it
 * applies one here: equality on a categorical dimension is the meaningful case,
 * and numeric / temporal columns and aggregates are skipped. The target names
 * the view tables that carry the column, so the predicate never reaches a table
 * without it. `@block/table` deliberately does not go through this — it binds by
 * `columnParamType` already, and reads membership straight off
 * {@link tablesCarrying} so a non-string column stays filterable there.
 */
export function filterableViewColumn(
  column: string | undefined,
  fieldType: DataType | undefined,
  byTable: ViewTableColumns,
): FieldFilterTarget | undefined {
  if (column === undefined || fieldType === undefined || columnParamType(fieldType) !== 'string') {
    return undefined;
  }
  const tables = tablesCarrying(byTable, [column]);
  return tables.length > 0 ? { column, tables } : undefined;
}
