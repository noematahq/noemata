import { addSpanAttributes } from '@noemata/telemetry';
import { ATTR_NOEMATA_DB_IN_MEMORY_CELLS } from '@noemata/telemetry/semconv';
import type { Table } from '@noemata/table/table.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import { runBoundInMemoryPlan, type InMemoryExecutor } from './in_memory_executor.ts';
import { inMemoryPlanCells } from './in_memory_plan_cells.ts';
import {
  appendSQLTaskResult,
  appendSQLTaskTables,
  decodeSQLTaskTable,
  runWithSQLTaskTables,
} from './sql_task_tables.ts';
import { encodeSQLBoundTask, SQLWireReader } from './sql_worker_codec.ts';
import type { SQLWorkerArena } from './sql_worker_arena.ts';
import type { SQLWorkerInput, SQLWorkerMessage, SQLWorkerOutput } from './sql_worker_types.ts';

/**
 * Registers the `executeSQL` task, which runs the plans their builder bound
 * (`publishBoundInMemoryPlan`). Register once per manager. Supply the
 * source or bundled SQL entry point explicitly.
 */
export function createSQLWorker(
  manager: WorkerTaskRegistry,
  options: {
    filename: URL;
    /**
     * A plan that works on fewer cells than this ({@link inMemoryPlanCells})
     * runs on the calling thread, where it costs less than a round trip to a
     * worker. `0` sends every plan requiring row operations to a worker.
     * Column-only projections run inline.
     * Submissions wait for worker capacity before encoding their tables.
     */
    inlineBelowCells: number;
    /**
     * The arena that holds input and result bytes; `null` sends every table
     * in a packet with its own storage. Pass the same instance's `resources`
     * to the manager for the `sql` kind. A worker run acquires its inputs'
     * blocks before it waits for worker capacity, and waits for arena memory
     * while other tasks hold it. An input table keeps its block for later
     * tasks until the execution's `lifetime` is disposed, or until eviction
     * when the execution has none. A result is copied out of its block. With
     * a `lifetime`, the block stays allocated until the lifetime is disposed,
     * and a later task that takes the result as an input reads the block.
     */
    arena: SQLWorkerArena | null;
  },
): InMemoryExecutor {
  const { arena } = options;
  const task = manager.register('sql', {
    filename: options.filename,
    name: 'executeSQL',
    failureMode: 'reject',
    inline: (input: SQLWorkerInput) =>
      runBoundInMemoryPlan(input.plan, input.tables, input.parameters),
    encode: (input: SQLWorkerInput) => {
      const { plan } = input;
      const message = encodeSQLBoundTask(plan.handle, input.parameters);
      // The message's claim keeps the result block until the worker can no longer write into it.
      const release = appendSQLTaskResult(message, input.acquisition);
      appendSQLTaskTables(message, plan.inputs, input.tables, input.acquisition);
      return { value: message satisfies SQLWorkerMessage, transferList: [], release };
    },
    decode: (output: SQLWorkerOutput, input: SQLWorkerInput): Table =>
      decodeSQLTaskTable(
        new SQLWireReader(output),
        input.plan.inputs,
        input.tables,
        arena,
        input.acquisition,
        input.lifetime,
      ),
    dispatch: null,
    // The release of the task's acquisition and claim frees its result block.
    discard: () => {},
  });
  return (plan, tables, runOptions) => {
    const { parameters } = runOptions;
    const inline = {
      mode: 'inline',
      run: () => {
        runOptions.signal.throwIfAborted();
        return runBoundInMemoryPlan(plan, tables, parameters);
      },
    } as const;
    if (plan.projects) {
      addSpanAttributes({ [ATTR_NOEMATA_DB_IN_MEMORY_CELLS]: 0 });
      return inline;
    }
    if (task.mode === 'worker') {
      const cells = inMemoryPlanCells(plan.work, tables);
      addSpanAttributes({ [ATTR_NOEMATA_DB_IN_MEMORY_CELLS]: cells });
      if (cells < options.inlineBelowCells) {
        return inline;
      }
    }
    const { lifetime, signal } = runOptions;
    const taskOptions = { signal, whenFull: 'wait' } as const;
    return {
      mode: task.mode,
      run: () =>
        runWithSQLTaskTables(
          arena,
          {
            worker: task.mode === 'worker',
            names: plan.inputs,
            tables,
            // No object owns a bound plan across runs.
            resultSize: null,
            lifetime,
            signal,
          },
          (acquisition) =>
            task.run({ plan, tables, parameters, lifetime, acquisition }, taskOptions),
        ),
    };
  };
}
