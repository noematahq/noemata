import type { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import type { StatementASTDialects } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import type { InMemoryTypeRulesByDialect } from '@noemata/sql/plan/in_memory_type_rules.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';
import { encodeSQLTaskResult, readSQLTaskTables } from './execute_sql_worker.ts';
import { runEngineStatement } from './in_memory_engine.ts';
import type { KeptStatementPlans } from './in_memory_statement_program.ts';
import type { SQLWorkerArenaAccess } from './sql_worker_arena_resources.ts';
import { SQLWireReader } from './sql_worker_codec.ts';
import {
  EXECUTE_TASK_SETTINGS,
  EXECUTE_TASK_STATEMENT,
  type StatementExecuteMessage,
  type StatementExecuteOutput,
} from './statement_execute_codec.ts';
import { serveStatementTask, type StatementTaskAnswer } from './statement_task.ts';

/** What a worker plans and runs statement ASTs with; it lives as long as the worker. */
export interface StatementWorkerEngine {
  /** The dialects whose statements the worker reads. */
  readonly dialects: StatementASTDialects;
  /** The type rules that the worker types plans with, by dialect. */
  readonly rules: InMemoryTypeRulesByDialect;
  /**
   * The worker's cache of fragment programs and of the plans of kept
   * statements (`KeptStatementPlans`), which is its view of the kept
   * regions of the calling thread (`FragmentPrograms`).
   *
   * - Owner: this worker.
   * - Key: the calling thread's ID of a kept region, the chunk of a record
   *   and the record's offset; for the plans of a statement, the chunk and
   *   offset of its root fragment, and under it the key of
   *   `KeptStatementPlans`.
   * - Release: the `disposeRegions` control of a region drops the region's
   *   programs and plans when the worker's holder drops its view
   *   (`serveRegionDisposal`), and a read drops the programs and plans of a
   *   chunk whose generation changed.
   * - Bound: none beyond the operation records of the fragments that the
   *   worker's views of kept regions hold, and the plans of the statements
   *   whose roots those fragments are, with the plan cache of each planning
   *   (`KeptPlanning`).
   */
  readonly programs: FragmentPrograms<KeptStatementPlans>;
}

/**
 * Serves an execute task in a worker (`serveStatementTask`): plans the
 * statement the task carries over the task's tables and runs the plan.
 * `holder` is the worker's view of the calling thread's regions. The result
 * is the table, or the refusal of the planner or the typer, which runs the
 * statement in the database. The worker reads no table of a task that it
 * answers with an AST error.
 *
 * The task runs in a `TableBufferScope` and with `arena` as `executeSQLWorker`
 * does.
 */
export function executeStatementWorker(
  input: StatementExecuteMessage,
  holder: ASTRegionHolder,
  engine: StatementWorkerEngine,
  arena: SQLWorkerArenaAccess | null,
): WorkerResult<StatementExecuteOutput | StatementTaskAnswer> {
  const buffers = new TableBufferScope();
  try {
    return serveStatementTask(input, EXECUTE_TASK_STATEMENT, holder, engine.dialects, {
      serve(statement, dialect, end) {
        const reader = new SQLWireReader(input, end);
        const block = reader.resultBlock();
        const { tables, blocks } = readSQLTaskTables(reader, arena);
        const result = runEngineStatement(
          dialect,
          engine.programs,
          {
            ast: statement,
            settings: dialect.settings(input[EXECUTE_TASK_SETTINGS] as string),
          },
          tables,
          engine.rules,
        );
        return encodeSQLTaskResult(result, arena, blocks, block);
      },
      // The main thread frees the result block when it releases the task.
      discard() {},
    });
  } finally {
    buffers[Symbol.dispose]();
  }
}
