import { expect, it } from 'vitest';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { DensifyPlan } from '../../shared/blocks/nodes/expressions/densify/densify_plan.ts';
import { createSQLWorker } from '../../shared/db/create_sql_worker.ts';
import { runBoundInMemoryPlan } from '../../shared/db/in_memory_executor.ts';
import { resultTable } from '../../shared/db/testing/result_table.ts';

it.each([false, true])(
  'matches inline ordering when densification adds rows: %s',
  async (addsRows) => {
    const lifetime = new AbortController();
    const pool = new WorkerPoolManager(
      { enabled: true, kinds: { sql: { max_threads: 1 } } },
      { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
    );
    try {
      const source = Table.fromArrays(
        { t: addsRows ? [0, 120_000] : [0, 60_000, 120_000] },
        { types: { t: timestamp(TimeUnit.MILLISECOND) } },
      )
        .withTimeContext({
          window: { start: 0, end: 180_000 },
          effective: { start: 0, end: 180_000 },
          shiftMs: 0,
          timezone: 'UTC',
          buckets: { column: 't', interval: { value: 1, unit: 'minutes' } },
        })
        .withOrdering([{ column: 't', direction: 'asc' }]);
      const planned = new DensifyPlan('t', [], 0).plan(source);
      const inline = planned.finish(runBoundInMemoryPlan(planned.plan, planned.tables, []));
      const execute = createSQLWorker(pool, {
        filename: new URL('./sql_worker.ts', import.meta.url),
        inlineBelowCells: 0,
        arena: null,
      });
      const work = execute(planned.plan, planned.tables, {
        lifetime: null,
        signal: lifetime.signal,
        parameters: [],
      });
      expect(work.mode).toBe('worker');
      const received = planned.finish(resultTable(await work.run()));
      expect(inline.ordering).toEqual(addsRows ? [] : source.ordering);
      expect({
        rows: received.toRecords(),
        ordering: received.ordering,
        meta: received.meta,
      }).toEqual({ rows: inline.toRecords(), ordering: inline.ordering, meta: inline.meta });
    } finally {
      lifetime.abort();
      await pool.destroy();
    }
  },
);
