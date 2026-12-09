import { firstValueFrom } from 'rxjs';
import { afterEach, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { planValues } from '@noemata/frames/shared/db/plan_values.ts';
import type { InMemoryEngine } from '@noemata/frames/shared/db/in_memory_engine.ts';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { Table } from '@noemata/table/table.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import type { ClickHouseDispatch } from '../../shared/db/clickhouse_dispatch.ts';
import { createClickHouseInMemoryRuntime } from '../../shared/db/create_clickhouse_in_memory_runtime.ts';
import { createClickHouseDBEngine } from '../../shared/db/create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from '../../shared/db/resources/resource_ledger_store.ts';

const filename = new URL('../../../../frames/src/server/db/sql_worker.ts', import.meta.url);
const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);
const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];

afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

/** A dispatch that fails the test when a statement reaches the database. */
function throwingDispatch(): ClickHouseDispatch {
  const fail = (method: string) => (): never => {
    throw new Error(`dispatch.${method} must not be called for a statement served in memory`);
  };
  return { query: fail('query'), exec: fail('exec') };
}

/** A pool manager with the signal that ends it. */
function pool(): { manager: WorkerPoolManager; signal: AbortSignal } {
  const lifetime = new AbortController();
  const manager = new WorkerPoolManager(
    { enabled: true, kinds: { sql: { max_threads: 1 } } },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  lifetimes.push(lifetime);
  pools.push(manager);
  return { manager, signal: lifetime.signal };
}

it('plans and runs the statements of a DB engine in a SQL worker', async () => {
  const { manager, signal } = pool();
  const runtime = createClickHouseInMemoryRuntime(manager, {
    filename,
    inlineBelowCells: 0,
    arena: null,
    signal,
  });
  const modes: string[] = [];
  // Records where the engine of the pool runs each statement.
  const engine: InMemoryEngine<unknown> = {
    execute(statement, tables, options) {
      const execution = runtime.engine.execute(statement, tables, options);
      modes.push(execution.mode);
      return execution;
    },
    render: (statement, options) => runtime.engine.render(statement, options),
  };
  const db = createClickHouseDBEngine({
    inMemory: { executor: runtime.executor, engine },
    cache: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: 'default',
    dispatch: throwingDispatch(),
    connection: {
      url: new URL('http://127.0.0.1:8123'),
      fetch: (input, init) => fetch(input, init),
    },
    logger: new ServerLoggerProvider().get(),
    deployment: 'noemata',
    ledger: NO_RESOURCE_LEDGER,
    querySettings: null,
  });
  const instance = await db.discover(EMPTY_VIEW);
  const run = async (sql: string, parameters: Record<string, unknown>) => {
    const plan = db.plan(db.compileStatement(instance, q.uncached.syntax.statement(sql)), {
      closed: true,
    });
    return (
      await firstValueFrom(
        db.execute(plan, {
          kind: 'panel',
          values: planValues(plan, parameters),
          tables: new Map([['ext', Table.fromArrays({ id: [1, 2, 3], name: ['a', 'b', 'c'] })]]),
        }),
      )
    ).toRecords();
  };
  expect({
    // The second statement is composed in the region that the first one released.
    filtered: await run('SELECT name FROM ext WHERE id > {least:Int64} ORDER BY id', { least: 1 }),
    counted: await run('SELECT count() AS n FROM ext WHERE name != {skip:String}', { skip: 'b' }),
    modes,
  }).toEqual({
    filtered: [{ name: 'b' }, { name: 'c' }],
    counted: [{ n: 2n }],
    modes: ['worker', 'worker'],
  });
});

it('refuses a second runtime for one manager', () => {
  const { manager, signal } = pool();
  const options = { filename, inlineBelowCells: 0, arena: null, signal };
  createClickHouseInMemoryRuntime(manager, options);
  expect(() => createClickHouseInMemoryRuntime(manager, options)).toThrow(WorkerPoolError);
});
