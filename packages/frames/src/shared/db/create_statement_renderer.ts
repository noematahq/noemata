import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type {
  PrintedStatement,
  StatementASTDialects,
} from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import { renderStatementAST } from './render_statement_worker.ts';
import {
  decodeRendered,
  encodeRenderTask,
  type StatementRenderInput,
  type StatementRenderOutput,
} from './statement_render_codec.ts';
import { statementDialect, type StatementTaskSends } from './statement_task.ts';

/**
 * Renders a statement AST to the SQL text of `dialect` with its parameter
 * record.
 *
 * @throws ASTStaleFragmentError when the root's region freed the root's
 * chunk, or a region freed the chunk of a fragment the render read.
 * @throws ASTRegionDisposedError when a region of the statement is disposed.
 * @throws ASTFormatMismatchError when a worker's build has another format
 * or another tag table of the dialect than the calling thread.
 * @throws the error of `signal` unchanged when the render is aborted.
 */
export type StatementRenderer = (
  statement: StatementAST,
  options: { dialect: SQLDialect; pretty: boolean; signal: AbortSignal },
) => Promise<PrintedStatement>;

/**
 * Registers the `renderStatement` task in the `sql` kind of `manager` and
 * returns the renderer. `registerStatementTasks` calls it once per manager
 * with the manager's `sends`.
 *
 * With the pool enabled, a task carries the statement's root address and
 * the states of its kept regions (`statement_task.ts`), and its dispatch
 * brings the receiving worker's view of those regions up to date before
 * the task. With the pool disabled, the
 * printers of `dialects` print the statement on the calling thread from the
 * caller's regions, and no bytes move.
 */
export function createStatementRenderer(
  manager: WorkerTaskRegistry,
  sends: StatementTaskSends,
  options: {
    filename: URL;
    /** The dialects of renders on the calling thread. The worker entry holds its own. */
    dialects: StatementASTDialects;
  },
): StatementRenderer {
  const { dialects } = options;
  const task = manager.register('sql', {
    filename: options.filename,
    name: 'renderStatement',
    failureMode: 'reject',
    inline: (input: StatementRenderInput) =>
      renderStatementAST(input.statement, statementDialect(dialects, input.dialect), input.pretty),
    encode: (input: StatementRenderInput) =>
      encodeRenderTask(input, statementDialect(dialects, input.dialect).fingerprint, sends),
    decode: decodeRendered,
    dispatch: (input: StatementRenderInput, worker) =>
      sends.dispatch(input.statement.regions, worker),
    discard: (_output: StatementRenderOutput) => {},
  });
  return (statement, { dialect, pretty, signal }) =>
    sends.run(task, { statement, dialect, pretty }, signal);
}
