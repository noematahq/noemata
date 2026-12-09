import type {
  StatementASTDialect,
  StatementASTDialects,
} from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { InMemoryTypeRulesByDialect } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import { onAbort } from '@noemata/std/abort.ts';
import type { Table } from '@noemata/table/table.ts';
import { addSpanAttributes } from '@noemata/telemetry';
import { ATTR_NOEMATA_DB_IN_MEMORY_CELLS } from '@noemata/telemetry/semconv';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import type { StatementRenderer } from './create_statement_renderer.ts';
import { CallingThreadInMemoryEngine, type InMemoryEngine } from './in_memory_engine.ts';
import type { InMemoryRunResult } from './in_memory_statement_program.ts';
import { runWithSQLTaskTables } from './sql_task_tables.ts';
import type { SQLWorkerArena } from './sql_worker_arena.ts';
import {
  decodeExecuted,
  encodeExecuteTask,
  type StatementExecuteInput,
  type StatementExecuteOutput,
} from './statement_execute_codec.ts';
import { statementDialect, type StatementTaskSends } from './statement_task.ts';

/**
 * Creates the in-memory engine of one dialect over the `executeStatement`
 * task of a manager.
 *
 * The engine decides where a statement runs before it is planned, from the
 * tables alone: their cells are the sum of rows times columns over every
 * table of the execution. With fewer cells than `inlineBelowCells`, or with
 * the pool disabled, the statement is planned and run on the calling thread
 * from the caller's regions. Otherwise a worker plans and runs it, and the
 * task carries the statement's root address, the states of its regions and
 * every table (`statement_execute_codec.ts`); `StatementTaskSends.run`
 * brings a worker's regions up to date before the task, so the tables are
 * encoded once, or twice when a worker answers the task with needs. The
 * count is an upper bound of the cells that the plan reads, because the
 * caller knows neither the columns nor the rows that the plan prunes. With
 * an arena, a worker run acquires the blocks of every table before it
 * waits for worker capacity, waits for arena memory while other tasks hold
 * it (`SQLWorkerArena.acquire`), and releases the blocks once its task has
 * settled.
 *
 * A task carries the parameter values of its statement by structured clone.
 * A value that the platform cannot clone (a function, a symbol, an object
 * with a function property) is found by the clone of the task's one
 * `postMessage`: the pool rejects the task with the `DataCloneError` of that
 * call, frees what the encoding took, and keeps its worker. The engine then
 * plans and runs the statement on the calling thread, where the planner
 * reads the value in place, so the outcome is the calling thread's: the
 * table when the plan reads no such value, or the planner's refusal. No
 * value is walked or cloned a second time to find this, and a statement
 * whose values clone pays nothing. `mode` stays `worker` for such an
 * execution, because the engine chose the worker before the task was
 * encoded.
 *
 * No owner has to report the disposal of a kept region. The region calls
 * the engine's calling-thread engine, which drops its programs of the
 * region, and the pool's sender, which sends the disposal to a worker in a
 * task of its own (`StatementTaskSends`); the worker that reads it drops
 * its view and its programs of the region. Both happen at the disposal,
 * without a further statement.
 *
 * The engine ends with the pool: when the `signal` of
 * `createStatementExecutor` is aborted, its calling-thread engine is
 * disposed, so no region holds it afterwards.
 */
export type StatementEngineFactory = <Settings>(options: {
  /** The dialect of the engine's statements, as the worker entry names it. */
  name: SQLDialect;
  /** The calling thread's entry of the dialect, which is the entry of `name` that the manager's tasks were registered with. */
  dialect: StatementASTDialect<Settings>;
  /** See above. `0` sends every statement to a worker of an enabled pool. */
  inlineBelowCells: number;
}) => InMemoryEngine<Settings>;

/**
 * Registers the `executeStatement` task in the `sql` kind of `manager` and
 * returns the factory of the in-memory engines of its dialects.
 * `registerStatementTasks` calls it once per manager with the manager's
 * `sends`.
 */
export function createStatementExecutor(
  manager: WorkerTaskRegistry,
  sends: StatementTaskSends,
  options: {
    filename: URL;
    /** The dialects that the manager's statement tasks were registered with. */
    dialects: StatementASTDialects;
    /** The renderer of the manager's `sql` kind. */
    render: StatementRenderer;
    /** The arena of the manager's `sql` kind, as `createSQLWorker` takes it. */
    arena: SQLWorkerArena | null;
    /** The type rules of plans that run on the calling thread, by dialect. */
    rules: InMemoryTypeRulesByDialect;
    /** The lifetime of the pool of `manager`, which is the lifetime of the engines of the factory. */
    signal: AbortSignal;
  },
): StatementEngineFactory {
  const { arena, dialects, render, rules } = options;
  const lifetime = options.signal;
  const task = manager.register('sql', {
    filename: options.filename,
    name: 'executeStatement',
    failureMode: 'reject',
    inline: (
      input: StatementExecuteInput,
      { signal },
    ): InMemoryRunResult | Promise<InMemoryRunResult> =>
      input.inline
        .execute(input.statement, input.tables, {
          signal,
          lifetime: input.lifetime,
          resultSize: null,
        })
        .run(),
    encode: (input: StatementExecuteInput) => encodeExecuteTask(input, sends),
    decode: (output: StatementExecuteOutput, input: StatementExecuteInput) =>
      decodeExecuted(output, input, arena),
    dispatch: (input: StatementExecuteInput, worker) =>
      sends.dispatch(input.statement.ast.regions, worker),
    // The release of the task's acquisition and claim frees its result block.
    discard: () => {},
  });
  return <Settings>({
    name,
    dialect,
    inlineBelowCells,
  }: {
    name: SQLDialect;
    dialect: StatementASTDialect<Settings>;
    inlineBelowCells: number;
  }): InMemoryEngine<Settings> => {
    if (statementDialect(dialects, name) !== dialect) {
      throw new WorkerPoolError(
        `The statement AST dialect of the ${name} engine is not the one its tasks were registered with`,
      );
    }
    const inline = new CallingThreadInMemoryEngine({ dialect, rules });
    onAbort(lifetime, () => inline[Symbol.dispose]());
    return {
      execute(statement, tables, options) {
        const { signal, lifetime, resultSize } = options;
        signal.throwIfAborted();
        const cells = tableCells(tables);
        addSpanAttributes({ [ATTR_NOEMATA_DB_IN_MEMORY_CELLS]: cells });
        if (task.mode !== 'worker' || cells < inlineBelowCells) {
          return inline.execute(statement, tables, options);
        }
        return {
          mode: 'worker',
          run: async () => {
            try {
              return await runWithSQLTaskTables(
                arena,
                {
                  worker: task.mode === 'worker',
                  names: [...tables.keys()],
                  tables,
                  resultSize,
                  lifetime,
                  signal,
                },
                (acquisition) =>
                  sends.run(
                    task,
                    { name, dialect, statement, tables, lifetime, acquisition, inline },
                    signal,
                  ),
              );
            } catch (error) {
              if (!isDataCloneError(error)) {
                throw error;
              }
              // The task holds a parameter value that cannot be cloned, which the calling thread
              // reads in place.
              return inline.execute(statement, tables, options).run();
            }
          },
        };
      },
      render: (statement, { pretty, signal }) =>
        render(statement, { dialect: name, pretty, signal }),
    };
  };
}

/**
 * Whether `error` is the error of a `postMessage` whose message holds a
 * value that cannot be cloned.
 */
function isDataCloneError(error: unknown): boolean {
  return error instanceof Error && error.name === 'DataCloneError';
}

/** The cells of `tables`: rows times columns, summed over the tables. */
function tableCells(tables: ReadonlyMap<string, Table>): number {
  let cells = 0;
  for (const table of tables.values()) {
    cells += table.numRows * table.numCols;
  }
  return cells;
}
