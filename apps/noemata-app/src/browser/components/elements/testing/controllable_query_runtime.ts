import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { Table } from '@noemata/table/table.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '@noemata/frames/shared/testing/view_fixtures.ts';

/** A single-table view so `@expr/query` blocks reach the controllable `engine.query`. */
const MOCK_VIEW: ParameterizedViewNode = parameterizedViewOf({
  spans: { table: 'spans', timestamp: q.cached.syntax.expression('Timestamp'), scalars: new Map() },
});

/**
 * A frame runtime whose queries remain pending until `resolve` or `reject` is
 * called. Each call settles the latest in-flight query. Both methods do
 * nothing when no query is in flight; use `isPending` and `subscribe` to wait
 * for a query before settling it.
 */
export function createControllableQueryRuntime() {
  let current: { resolve: (table: Table) => void; reject: (error: unknown) => void } | null = null;
  const listeners = new Set<() => void>();

  function setCurrent(next: typeof current) {
    current = next;
    for (const listener of listeners) {
      listener();
    }
  }

  const runtime = createMockFrameRuntime({
    view: MOCK_VIEW,
    engine: {
      query: () =>
        new Promise<Table>((resolve, reject) => {
          setCurrent({ resolve, reject });
        }),
    },
  });

  return {
    runtime,
    resolve: (table: Table) => {
      current?.resolve(table);
      setCurrent(null);
    },
    reject: (error: unknown) => {
      current?.reject(error);
      setCurrent(null);
    },
    /** Whether a query is in flight and can be settled. */
    isPending: () => current !== null,
    /** Calls `listener` when the in-flight query changes. Returns the unsubscribe function. */
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Like {@link createControllableQueryRuntime}, but tracks EVERY in-flight query
 * so one Resolve/Reject settles a whole dashboard at once. `resolveAll` hands
 * each query the table its SQL maps to (via `dataFor`), so a dashboard's many
 * blocks each get their own dataset; `rejectAll` fails them all together.
 */
export function createMultiQueryRuntime() {
  const pending: Array<{
    sql: string;
    resolve: (table: Table) => void;
    reject: (error: unknown) => void;
  }> = [];

  const runtime = createMockFrameRuntime({
    view: MOCK_VIEW,
    engine: {
      query: (query) =>
        new Promise<Table>((resolve, reject) => {
          const sql = typeof query === 'string' ? query : query.sql;
          pending.push({ sql, resolve, reject });
        }),
    },
  });

  return {
    runtime,
    resolveAll: (dataFor: (sql: string) => Table) => {
      for (const { sql, resolve } of pending.splice(0)) {
        resolve(dataFor(sql));
      }
    },
    rejectAll: (error: unknown) => {
      for (const { reject } of pending.splice(0)) {
        reject(error);
      }
    },
  };
}
