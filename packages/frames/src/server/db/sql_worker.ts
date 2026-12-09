import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_SYNC_REGIONS,
} from '@noemata/sql/ast/ast_region_sync.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { serveNativeWorker } from '@noemata/workers/native_worker_protocol.ts';
import { executeSQLWorker } from '../../shared/db/execute_sql_worker.ts';
import { executeStatementWorker } from '../../shared/db/execute_statement_worker.ts';
import type { KeptStatementPlans } from '../../shared/db/in_memory_statement_program.ts';
import { renderStatementWorker } from '../../shared/db/render_statement_worker.ts';
import { openSQLWorkerArena } from '../../shared/db/sql_worker_arena_resources.ts';
import { SQLWorkerPrograms } from '../../shared/db/sql_worker_programs.ts';
import type { SQLWorkerMessage } from '../../shared/db/sql_worker_types.ts';
import type { StatementExecuteMessage } from '../../shared/db/statement_execute_codec.ts';
import type { StatementRenderMessage } from '../../shared/db/statement_render_codec.ts';
import {
  serveChunkFrees,
  serveRegionDisposal,
  serveRegionSync,
} from '../../shared/db/statement_task.ts';

/**
 * Node SQL worker entry; imports only the table codec, the executor, the
 * dialects' type rules, and the reader, the printers and the planner of AST
 * fragments, without an application bootstrap. The worker's view of the
 * calling thread's AST regions, its fragment programs and its kept statement
 * plans live as long as the worker.
 */
serveNativeWorker((resources) => {
  const arena = openSQLWorkerArena(resources);
  const programs = new SQLWorkerPrograms();
  const regions = new ASTRegionHolder();
  const dialects = { clickhouse: CLICKHOUSE_STATEMENT_AST };
  const engine = {
    dialects,
    rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
    programs: new FragmentPrograms<KeptStatementPlans>(),
  };
  return {
    tasks: {
      executeSQL: (input: SQLWorkerMessage) => executeSQLWorker(input, programs, arena),
      executeStatement: (input: StatementExecuteMessage) =>
        executeStatementWorker(input, regions, engine, arena),
      renderStatement: (input: StatementRenderMessage) =>
        renderStatementWorker(input, regions, dialects),
    },
    controls: {
      [AST_SYNC_REGIONS]: (input: readonly unknown[]) => serveRegionSync(input, regions),
      [AST_DISPOSE_REGIONS]: (ids: readonly number[]) =>
        serveRegionDisposal(ids, regions, engine.programs),
      [AST_FREE_CHUNKS]: (freed: readonly number[]) => serveChunkFrees(freed, engine.programs),
    },
  };
});
