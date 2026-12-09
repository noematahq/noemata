import { defer, identity, tap, type BehaviorSubject, type MonoTypeOperatorFunction } from 'rxjs';
import { bool, float64, int32, timestamp, TimeUnit, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import type { CommandRunEvent } from '../../../../commands/command_runner.ts';

/** The state of one progress indicator of a command run. */
interface CommandProgressRow {
  /** When the indicator last started, updated, or stopped. */
  Time: Date;
  /** The indicator's ID within the run, starting at `1`. */
  ID: number;
  /** The latest message, or the closing message once the indicator stops. */
  Message: string;
  /** The latest count, `0` before the first update. */
  Current: number;
  /** Total count, or `null` when the indicator has no total. */
  Total: number | null;
  /** Whether the indicator has stopped. */
  Done: boolean;
}

const PROGRESS_COLUMN_TYPES = {
  Time: timestamp(TimeUnit.MILLISECOND),
  ID: int32(),
  Message: utf8(),
  Current: float64(),
  Total: float64(),
  Progress: float64(),
  Done: bool(),
};

/** Returns `current / total`, or `null` when there is no total or the total is `0`. */
export function progressFraction(current: number, total: number | null): number | null {
  return total === null || total === 0 ? null : current / total;
}

/**
 * Builds a typed progress table, including for an empty `rows` array. The
 * `Progress` column holds `Current / Total`, or `null` when there is no total
 * or the total is `0`.
 */
function commandProgressTable(rows: readonly CommandProgressRow[]): Table {
  return Table.fromArrays(
    {
      Time: rows.map((row) => row.Time),
      ID: rows.map((row) => row.ID),
      Message: rows.map((row) => row.Message),
      Current: rows.map((row) => row.Current),
      Total: rows.map((row) => row.Total),
      Progress: rows.map((row) => progressFraction(row.Current, row.Total)),
      Done: rows.map((row) => row.Done),
    },
    { types: PROGRESS_COLUMN_TYPES },
  );
}

/**
 * Returns `rows` with the indicator that `event` reports added or changed, or
 * `null` when `event` does not report a progress indicator.
 */
function applyProgressEvent(
  rows: readonly CommandProgressRow[],
  event: CommandRunEvent,
  Time: Date,
): CommandProgressRow[] | null {
  if ('progress' in event) {
    const { id, message, total } = event.progress;
    return [
      ...rows,
      {
        Time,
        ID: id,
        Message: message,
        Current: 0,
        Total: total,
        Done: false,
      },
    ];
  }
  if ('progress_update' in event) {
    const { id, current, total, message } = event.progress_update;
    return rows.map((row) =>
      row.ID === id
        ? {
            ...row,
            Time,
            Message: message,
            Current: current,
            Total: total,
          }
        : row,
    );
  }
  if ('progress_done' in event) {
    const { id, message } = event.progress_done;
    return rows.map((row) =>
      row.ID === id ? { ...row, Time, Message: message, Done: true } : row,
    );
  }
  return null;
}

/**
 * Writes an empty progress table to `binding` when the run starts, then
 * updates the table after each indicator starts, updates, or stops. Passes
 * every event through unchanged. Does nothing when `binding` is `null`.
 */
export function recordProgress(
  binding: BehaviorSubject<unknown> | null,
  now: () => Date,
): MonoTypeOperatorFunction<CommandRunEvent> {
  if (binding === null) {
    return identity;
  }
  return (events$) =>
    defer(() => {
      let rows: CommandProgressRow[] = [];
      binding.next(commandProgressTable(rows));
      return events$.pipe(
        tap((event) => {
          const next = applyProgressEvent(rows, event, now());
          if (next !== null) {
            rows = next;
            binding.next(commandProgressTable(rows));
          }
        }),
      );
    });
}
