// Define the disposal symbols in this worker before importing modules that use them.
import '@noemata/std/dispose_symbols.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_SYNC_REGIONS,
} from '@noemata/sql/ast/ast_region_sync.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { serveBrowserWorker } from '@noemata/workers/browser_worker_protocol.ts';
import { executeSQLWorker } from '@noemata/frames/shared/db/execute_sql_worker.ts';
import { executeStatementWorker } from '@noemata/frames/shared/db/execute_statement_worker.ts';
import type { KeptStatementPlans } from '@noemata/frames/shared/db/in_memory_statement_program.ts';
import { renderStatementWorker } from '@noemata/frames/shared/db/render_statement_worker.ts';
import { SQLWorkerPrograms } from '@noemata/frames/shared/db/sql_worker_programs.ts';
import type { SQLWorkerMessage } from '@noemata/frames/shared/db/sql_worker_types.ts';
import type { StatementExecuteMessage } from '@noemata/frames/shared/db/statement_execute_codec.ts';
import type { StatementRenderMessage } from '@noemata/frames/shared/db/statement_render_codec.ts';
import {
  serveChunkFrees,
  serveRegionDisposal,
  serveRegionSync,
} from '@noemata/frames/shared/db/statement_task.ts';

const programs = new SQLWorkerPrograms();
// The worker's view of the document's AST regions, which lives as long as the worker.
const regions = new ASTRegionHolder();
const dialects = { clickhouse: CLICKHOUSE_STATEMENT_AST };
// The worker's fragment programs and kept statement plans of the document's kept regions, which
// live as long as the worker.
const engine = {
  dialects,
  rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
  programs: new FragmentPrograms<KeptStatementPlans>(),
};

serveBrowserWorker({
  tasks: {
    executeSQL: (input: SQLWorkerMessage) => executeSQLWorker(input, programs, null),
    executeStatement: (input: StatementExecuteMessage) =>
      executeStatementWorker(input, regions, engine, null),
    renderStatement: (input: StatementRenderMessage) =>
      renderStatementWorker(input, regions, dialects),
  },
  controls: {
    [AST_SYNC_REGIONS]: (input: readonly unknown[]) => serveRegionSync(input, regions),
    [AST_DISPOSE_REGIONS]: (ids: readonly number[]) =>
      serveRegionDisposal(ids, regions, engine.programs),
    [AST_FREE_CHUNKS]: (freed: readonly number[]) => serveChunkFrees(freed, engine.programs),
  },
});
