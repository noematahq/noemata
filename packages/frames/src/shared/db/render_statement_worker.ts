import type { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type {
  PrintedStatement,
  StatementASTDialect,
  StatementASTDialects,
} from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';
import {
  encodeRendered,
  RENDER_TASK_PRETTY,
  RENDER_TASK_STATEMENT,
  renderParameters,
  type StatementRenderMessage,
  type StatementRenderOutput,
} from './statement_render_codec.ts';
import { serveStatementTask, type StatementTaskAnswer } from './statement_task.ts';

/**
 * Prints `statement` with the printer of `dialect` on the calling thread.
 *
 * @throws ASTStaleFragmentError when the root's region freed the root's
 * chunk, before the print or while it ran.
 * @throws ASTRegionDisposedError when the root's region is disposed.
 */
export function renderStatementAST(
  statement: StatementAST,
  dialect: StatementASTDialect,
  pretty: boolean,
): PrintedStatement {
  const root = statement.root;
  root.check();
  const printed = dialect.print(statement, { pretty });
  root.check();
  return printed;
}

/**
 * Serves a render task in a worker (`serveStatementTask`): prints the
 * statement with the printer of the task's dialect. `holder` is the
 * worker's view of the calling thread's regions.
 */
export function renderStatementWorker(
  input: StatementRenderMessage,
  holder: ASTRegionHolder,
  dialects: StatementASTDialects,
): WorkerResult<StatementRenderOutput | StatementTaskAnswer> {
  return serveStatementTask(input, RENDER_TASK_STATEMENT, holder, dialects, {
    serve: (statement, dialect, end) => ({
      value: encodeRendered(
        dialect.print(
          { ...statement, parameters: renderParameters(statement, input, end) },
          { pretty: input[RENDER_TASK_PRETTY] as boolean },
        ),
      ),
      transferList: [],
    }),
    discard: () => {},
  });
}
