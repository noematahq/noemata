import { ASTRegionSender } from '@noemata/sql/ast/ast_region_sender.ts';
import type { StatementASTDialects } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { InMemoryTypeRulesByDialect } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import {
  createStatementExecutor,
  type StatementEngineFactory,
} from './create_statement_executor.ts';
import { createStatementRenderer, type StatementRenderer } from './create_statement_renderer.ts';
import type { SQLWorkerArena } from './sql_worker_arena.ts';
import { StatementTaskSends } from './statement_task.ts';

/** What a manager's `sql` kind does with statement ASTs. */
export interface StatementTasks {
  /** Renders a statement to the SQL text of a dialect. */
  readonly render: StatementRenderer;
  /** Creates the in-memory engine of one dialect. */
  readonly engine: StatementEngineFactory;
}

/**
 * Registers the tasks of the `sql` kind of `manager` that carry statement
 * ASTs, next to `executeSQL`: `renderStatement` and `executeStatement`. It
 * creates the one `ASTRegionSender` of the kind, which every one of these
 * tasks encodes and dispatches its regions with, because the sender records
 * what each worker holds of the calling thread's regions.
 *
 * Call it once per manager, with the SQL worker entry as `filename` and the
 * signal that ends the manager's pool as `signal`. The sender and the
 * engines subscribe to the disposal of the kept regions they read
 * (`ASTRegion.onDispose`); the abort of `signal` removes the subscriptions,
 * so a region that outlives the pool holds neither.
 *
 * @throws WorkerPoolError when the tasks are registered for `manager`
 * already.
 */
export function registerStatementTasks(
  manager: WorkerTaskRegistry,
  options: {
    filename: URL;
    /** The calling thread's entry of each dialect. The worker entry holds its own. */
    dialects: StatementASTDialects;
    /** The arena of the manager's `sql` kind, as `createSQLWorker` takes it. */
    arena: SQLWorkerArena | null;
    /** The type rules of plans that run on the calling thread, by dialect. */
    rules: InMemoryTypeRulesByDialect;
    /** The lifetime of the pool of `manager`. */
    signal: AbortSignal;
  },
): StatementTasks {
  const { filename, dialects, signal } = options;
  const sends = new StatementTaskSends(new ASTRegionSender(), signal);
  const render = createStatementRenderer(manager, sends, { filename, dialects });
  const engine = createStatementExecutor(manager, sends, {
    filename,
    dialects,
    render,
    arena: options.arena,
    rules: options.rules,
    signal,
  });
  return { render, engine };
}
