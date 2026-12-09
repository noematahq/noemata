import { type Observable, of } from 'rxjs';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { runAbortable } from '../blocks/util/run_abortable.ts';
import type { DBViewMetadata } from './db_view_metadata.ts';
import type { FrameRuntime } from './frame_runtime.ts';

/** Column names each view table resolves, keyed by the table's view alias. */
export type ViewTableColumns = ReadonlyMap<string, ReadonlySet<string>>;

/** Empty view-table column map. */
export const EMPTY_VIEW_TABLE_COLUMNS: ViewTableColumns = new Map();

/** Returns resolvable column names by view-table alias; tables with lookup errors are omitted. */
export function createViewTableColumns$(
  metadata: DBViewMetadata,
  tables: readonly string[],
): Observable<ViewTableColumns> {
  if (tables.length === 0) {
    return of(EMPTY_VIEW_TABLE_COLUMNS);
  }
  return runAbortable(async (signal) => {
    const entries = await Promise.all(
      tables.map((table) =>
        metadata.columnNames(table, { signal }).then(
          (columns) => [[table, columns] as const],
          // A table whose columns can't be read contributes no entry.
          () => [],
        ),
      ),
    );
    return new Map(entries.flat());
  }).pipe(abortableShareReplay());
}

/**
 * Resolvable column names of every table of the view of `runtime`'s frame.
 * Physical schemas are shared by the engine; unsubscribing cancels abandoned
 * lookups.
 */
export function frameTableColumns$(runtime: FrameRuntime): Observable<ViewTableColumns> {
  const { view } = runtime.frame;
  return createViewTableColumns$(runtime.engine.metadata(view), [...view.lowered.relations.keys()]);
}

/** Returns view-table aliases that contain every requested column. */
export function tablesCarrying(byTable: ViewTableColumns, columns: readonly string[]): string[] {
  return [...byTable.entries()]
    .filter(([, resolvable]) => columns.every((column) => resolvable.has(column)))
    .map(([table]) => table);
}
