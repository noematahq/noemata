import { combineLatest, map, startWith, tap, type Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { JoinKeys } from '@noemata/table/ops/join_left.ts';
import type { BlockDeferOn } from '@noemata/frames-schema/blocks/nodes/blocks/defer.ts';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';

/** Normalize an authored {@link BlockDeferOn} into `Table.joinLeft` key pairs. */
export function normalizeDeferOn(on: BlockDeferOn): JoinKeys {
  if (typeof on === 'string') {
    return [[on, on]];
  }
  return Object.entries(on);
}

/**
 * Tracks which host table a defer entry most recently read through `visible`.
 */
export class DeferRows {
  /** The host rows, to bind as the entry's `visible`. */
  readonly visible$: Observable<Table>;
  /** The latest table the entry read from {@link visible$}, or `null` before its first read. */
  read: Table | null = null;

  constructor(rows$: Observable<Table>) {
    this.visible$ = rows$.pipe(
      tap((table) => {
        this.read = table;
      }),
    );
  }
}

/** A compiled `defer` entry: its landed Table stream plus its join keys. */
export interface CompiledDefer {
  name: string;
  on: JoinKeys;
  table$: Observable<Table>;
  /** The host rows the entry reads as `visible`, or `null` when the host binds none. */
  rows: DeferRows | null;
}

/** A landed table of an entry, and the host rows it was computed for (`null` for any rows). */
interface LandedDefer {
  table: Table;
  rows: Table | null;
}

/**
 * Left-joins landed entries onto the host table. An entry that reads
 * `visible` joins only a result emitted after it read the current host table;
 * other entries join their first result. The first emission contains the
 * host table without deferred columns. `pendingDefers` stays true while any
 * entry is unlanded, including while a visible-aware entry reads a new host
 * table. With no entries, returns the host stream with `pendingDefers: false`.
 */
export function joinDefers$(
  base$: Observable<Table>,
  entries: readonly CompiledDefer[],
): Observable<{ table: Table; pendingDefers: boolean }> {
  if (entries.length === 0) {
    return base$.pipe(map((table) => ({ table, pendingDefers: false })));
  }
  const landed = entries.map((entry) =>
    entry.table$.pipe(
      map((table): LandedDefer => ({ table, rows: entry.rows?.read ?? null })),
      startWith(null),
    ),
  );
  return combineLatest([base$, ...landed]).pipe(
    map((values) => {
      const [base, ...deferred] = values as [Table, ...(LandedDefer | null)[]];
      let table = base;
      let pendingDefers = false;
      deferred.forEach((entry, idx) => {
        if (entry === null || (entry.rows !== null && entry.rows !== base)) {
          pendingDefers = true;
          return;
        }
        table = table.joinLeft(entry.table, entries[idx].on);
      });
      return { table, pendingDefers };
    }),
    abortableShareReplay(),
  );
}
