import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { createSQLWorker } from '@noemata/frames/shared/db/create_sql_worker.ts';
import type { InMemoryRuntime } from '@noemata/frames/shared/db/in_memory_engine.ts';
import { registerStatementTasks } from '@noemata/frames/shared/db/register_statement_tasks.ts';
import type { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';

/**
 * Registers the tasks of the `sql` kind of `manager` and returns where a
 * ClickHouse DB engine runs its in-memory work over them: statements are
 * planned and run by the `executeStatement` task, and bound plans by
 * `executeSQL`. Call it once per manager, with the SQL worker entry as
 * `filename` and the signal that ends the manager's pool as `signal`
 * (`registerStatementTasks`).
 *
 * @throws WorkerPoolError when the tasks are registered for `manager`
 * already.
 */
export function createClickHouseInMemoryRuntime(
  manager: Parameters<typeof registerStatementTasks>[0],
  options: {
    filename: URL;
    /**
     * In-memory work on fewer cells than this runs on the calling thread
     * (`createSQLWorker`, `StatementEngineFactory`). `0` sends all of it to
     * a worker of an enabled pool.
     */
    inlineBelowCells: number;
    /** The arena of the manager's `sql` kind; `null` sends every table in a packet with its own storage. */
    arena: SQLWorkerArena | null;
    /** The lifetime of the pool of `manager`, which is the lifetime of the runtime. */
    signal: AbortSignal;
  },
): InMemoryRuntime {
  const { filename, inlineBelowCells, arena } = options;
  const rules = { clickhouse: CLICKHOUSE_IN_MEMORY_RULES };
  const statements = registerStatementTasks(manager, {
    filename,
    dialects: { clickhouse: CLICKHOUSE_STATEMENT_AST },
    arena,
    rules,
    signal: options.signal,
  });
  return {
    executor: createSQLWorker(manager, { filename, inlineBelowCells, arena }),
    engine: statements.engine({
      name: 'clickhouse',
      dialect: CLICKHOUSE_STATEMENT_AST,
      inlineBelowCells,
    }),
  };
}
