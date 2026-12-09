import { onAbort } from '@noemata/std/abort.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryRelationNode } from '@noemata/sql/query_node.ts';
import { tableRelation } from '@noemata/sql/compile/assembly.ts';
import type { DBDriver, DBQuery } from './db_driver.ts';
import { QueryCache } from './query_cache.ts';
import { projectedColumnNames } from './projected_column_names.ts';

/** The source used to inspect a view alias's columns. */
export interface ProbedSource {
  table: string;
  relation: QueryRelationNode | undefined;
}

/** Shares successful source schemas for the engine's lifetime. Failed or abandoned reads retry. */
export interface TableColumnProbe {
  columns(source: ProbedSource, signal: AbortSignal): Promise<ReadonlySet<string>>;
}

interface PendingTable {
  table: string;
  signal: AbortSignal;
  resolve: (columns: ReadonlySet<string> | undefined) => void;
  reject: (error: unknown) => void;
}

/** Batches physical schema misses in the same turn and derives pure projection names locally. */
export function createTableColumnProbe(
  driver: Pick<DBDriver, 'queryDialect' | 'lookups'>,
  query: DBQuery,
): TableColumnProbe {
  const completed = new Map<string, ReadonlySet<string>>();
  const flights = new QueryCache();
  let queued: PendingTable[] = [];

  async function flush(): Promise<void> {
    const batch = queued;
    queued = [];
    const active = batch.filter((entry) => !entry.signal.aborted);
    if (active.length === 0) {
      for (const entry of batch) {
        entry.reject(entry.signal.reason);
      }
      return;
    }
    const controller = new AbortController();
    const release = active.map(({ signal }) =>
      onAbort(signal, () => {
        if (active.every((entry) => entry.signal.aborted)) {
          controller.abort();
        }
      }),
    );
    try {
      const columns = await driver.lookups.tableColumns(
        active.map((entry) => entry.table),
        query,
        controller.signal,
      );
      for (const entry of batch) {
        entry.resolve(columns.get(entry.table));
      }
    } catch (error) {
      for (const entry of batch) {
        entry.reject(error);
      }
    } finally {
      release.forEach((stop) => stop());
      controller.abort();
    }
  }

  function cached(
    key: string,
    signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<ReadonlySet<string>>,
  ) {
    signal.throwIfAborted();
    const result = completed.get(key);
    if (result !== undefined) {
      return Promise.resolve(result);
    }
    return flights.getOrFetch(key, signal, async (shared) => {
      const columns = await read(shared);
      shared.throwIfAborted();
      completed.set(key, columns);
      return columns;
    });
  }

  async function describe(source: ProbedSource, signal: AbortSignal): Promise<ReadonlySet<string>> {
    const rows = await query<{ name: string }>(
      driver.lookups.describe(
        driver.queryDialect.render(
          q.uncached.select({
            items: [SELECT_STAR],
            from: source.relation ?? tableRelation(q.uncached, source.table),
          }),
        ),
      ),
      { kind: 'schema', signal, timeout: { ms: 2000, onTimeout: 'reject' }, allColumns: true },
    );
    return new Set(rows.map((row) => row.name));
  }

  function physical(table: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
    return cached(`table:${table}`, signal, async (shared) => {
      let columns: ReadonlySet<string> | undefined;
      try {
        columns = await new Promise<ReadonlySet<string> | undefined>((resolve, reject) => {
          queued.push({ table, signal: shared, resolve, reject });
          if (queued.length === 1) {
            queueMicrotask(() => void flush());
          }
        });
      } catch {
        shared.throwIfAborted();
      }
      // Catalog access can be restricted, or omit a missing table. DESCRIBE preserves its error.
      return columns?.size ? columns : describe({ table, relation: undefined }, shared);
    });
  }

  return {
    columns(source, signal) {
      if (source.relation === undefined) {
        return physical(source.table, signal);
      }
      const { relation } = source;
      return cached(`relation:${stringify(source)}`, signal, async (shared) => {
        const project = projectedColumnNames(relation, source.table, driver.queryDialect);
        if (project === undefined) {
          return describe(source, shared);
        }
        const columns = await physical(source.table, shared);
        return project(columns) ?? describe(source, shared);
      });
    },
  };
}
