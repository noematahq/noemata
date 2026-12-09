import { appendASTError, readASTError } from '@noemata/sql/ast/ast_error_codec.ts';
import { ASTFormatMismatchError } from '@noemata/sql/ast/ast_errors.ts';
import { AST_REGIONS_FINGERPRINT } from '@noemata/sql/ast/ast_format.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import type { ASTRegionSender } from '@noemata/sql/ast/ast_region_sender.ts';
import { AST_FREED_CHUNK_VALUES } from '@noemata/sql/ast/ast_region_sync.ts';
import { appendStatementAST, receiveStatementAST } from '@noemata/sql/ast/statement_ast_codec.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type {
  StatementASTDialect,
  StatementASTDialects,
} from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import { onAbort } from '@noemata/std/abort.ts';
import type { WorkerChannel } from '@noemata/workers/worker_channel.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { WorkerTask } from '@noemata/workers/worker_pool_types.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';

/*
 * The tasks of the `sql` kind that carry AST regions (`renderStatement`,
 * `executeStatement`) and the controls that bring a worker's view of the
 * kept regions up to date (`syncRegions`, `disposeRegions`). This module
 * holds what they share on the calling thread and in a worker.
 *
 * Statement task: the dialect, the calling thread's fingerprint of the
 * format and the dialect's tag table, the values of the task kind up to the
 * index it names, the statement (`statement_ast_codec.ts`), and the values
 * of the task kind after it.
 *
 * An answer that every task shares is an array that starts with AST_ERROR
 * and an error (`ast_error_codec.ts`); the result of a task kind starts
 * with a value that is not negative.
 */
const AST_ERROR = -2;

/** An answer in the layout above, or the result of a task kind. */
export type StatementTaskAnswer = readonly unknown[];

/** The entry of `dialect` in `dialects`. */
export function statementDialect(
  dialects: StatementASTDialects,
  dialect: SQLDialect,
): StatementASTDialect {
  const entry = dialects[dialect];
  if (entry === undefined) {
    throw new WorkerPoolError(`No statement AST dialect is registered for ${dialect}`);
  }
  return entry;
}

/**
 * Throws the AST error that `output` holds (`ast_error_codec.ts`); returns
 * for the result of a task kind.
 */
export function decodeStatementAnswer(output: StatementTaskAnswer): void {
  if (output[0] === AST_ERROR) {
    throw readASTError(output, 1);
  }
}

/**
 * The calling thread's side of the tasks of one pool's `sql` kind that carry
 * AST regions: the pool's one sender, with which each task encodes its
 * statement and dispatches its kept regions to the worker that receives it.
 *
 * The pool calls a task's `dispatch` with the worker that will run it, so
 * the sender posts what that worker lacks of the task's kept regions as a
 * control ahead of the task (`ASTRegionSender.dispatch`), and a disposal as
 * a control to each worker that holds the region. Each statement is one
 * task and at most one control, for one worker as for several.
 */
export class StatementTaskSends {
  /** The sender that every task of the kind encodes its regions with. */
  readonly #sender: ASTRegionSender;

  /**
   * `sender` is the pool's sender; the caller creates it, because a worker
   * entry loads this module and does not load the sender. `signal` is the
   * lifetime of the pool: its abort disposes the sender, which removes its
   * subscriptions to the regions and its listeners on the workers.
   */
  constructor(sender: ASTRegionSender, signal: AbortSignal) {
    this.#sender = sender;
    onAbort(signal, () => sender[Symbol.dispose]());
  }

  /**
   * Appends `statement` to the task message `message`. With `values` the
   * task carries the value of each parameter (`appendStatementAST`).
   */
  append(
    message: unknown[],
    transferList: ArrayBuffer[],
    statement: StatementAST,
    values: boolean,
  ): void {
    appendStatementAST(message, transferList, statement, this.#sender, values);
  }

  /** Brings `worker` to the current state of the kept regions of `regions`, before the pool sends it a task. */
  dispatch(regions: readonly ASTRegion[], worker: WorkerChannel): void {
    this.#sender.dispatch(regions, worker);
  }

  /**
   * Runs the statement task `task` with `input` and returns its result. No
   * check on the calling thread follows the task. A worker checks the root
   * fragment before and after it reads the statement
   * ({@link serveStatementTask}), a reader checks the generation of each
   * reference it follows, and the owner of a region frees a chunk only when
   * no reader holds a fragment of it (`ASTChunkRelease`).
   *
   * @throws the error of `signal` unchanged when the task is aborted.
   */
  run<Input, Result>(
    task: WorkerTask<Input, Result>,
    input: Input,
    signal: AbortSignal,
  ): Promise<Result> {
    return task.run(input, { signal, whenFull: 'wait' });
  }
}

/** What a worker keeps by the ID of a kept region of the calling thread, beside its view of the region. */
export interface RegionValues {
  /** Drops the values of `region`, whose view the worker's holder disposed. */
  release(region: number): void;
  /** Drops values for the `indexes` chunk indexes starting at `chunk` in `region`. */
  freeChunk(region: number, chunk: number, indexes: number): void;
}

/** What one kind of statement task does with the statement it received. */
export interface StatementTaskServer<Output> {
  /**
   * The result of the task for `statement`, read with `dialect`. `end` is
   * the index after the statement in the task, where the values of the
   * task kind continue.
   */
  serve(statement: StatementAST, dialect: StatementASTDialect, end: number): WorkerResult<Output>;
  /**
   * Frees what `output` holds outside its message. The worker calls it for
   * a result that it does not send, because the root fragment was freed
   * while `serve` read the statement.
   */
  discard(output: Output): void;
}

/** The answer that carries `error`, when it is an AST error. Another error is thrown. */
function errorAnswer(error: unknown): WorkerResult<StatementTaskAnswer> {
  const value: unknown[] = [AST_ERROR];
  if (!appendASTError(value, error)) {
    throw error;
  }
  return { value, transferList: [] };
}

/**
 * Serves a statement task in a worker. `input` is the task, whose statement
 * is at `at`; `holder` is the worker's view of the calling thread's
 * regions.
 *
 * The worker compares the fingerprint of the task with its own before it
 * reads a word, and receives the statement through the holder, whose views
 * the controls before the task brought to the task's state. The generation
 * of the root fragment's chunk is compared with the one the task names when
 * the statement is received (`receiveStatementAST`), and checked again
 * after `server.serve` read the statement, because a shared region can free
 * the root's chunk while the worker reads it in place. The regions of the
 * statement that are not kept are released when the task ends.
 *
 * An AST error is the answer of the task, which the calling thread throws
 * as the same error (`ast_error_codec.ts`): a root or a reference whose
 * chunk was freed, a disposed or unknown region, a view in a state before
 * the task's or a malformed regions run, and a build with another format or
 * tag table.
 */
export function serveStatementTask<Output extends readonly unknown[]>(
  input: readonly unknown[],
  at: number,
  holder: ASTRegionHolder,
  dialects: StatementASTDialects,
  server: StatementTaskServer<Output>,
): WorkerResult<Output | StatementTaskAnswer> {
  try {
    const name = input[0] as SQLDialect;
    const dialect = statementDialect(dialects, name);
    if (dialect.fingerprint !== input[1]) {
      throw new ASTFormatMismatchError(name);
    }
    const { statement, end } = receiveStatementAST(input, at, holder);
    const { root } = statement;
    try {
      const result = server.serve(statement, dialect, end);
      try {
        root.check();
      } catch (error) {
        server.discard(result.value);
        throw error;
      }
      return result;
    } finally {
      holder.release(statement.regions);
    }
  } catch (error) {
    return errorAnswer(error);
  }
}

/**
 * Serves the `syncRegions` control in a worker: brings `holder` to the
 * state of the kept regions that the control carries. A control of another
 * format changes nothing, and the next statement task, whose fingerprint
 * covers the format, answers with `ASTFormatMismatchError`.
 *
 * @throws ASTSyncError when the control does not fit the holder's views,
 * which stops the worker.
 */
export function serveRegionSync(input: readonly unknown[], holder: ASTRegionHolder): void {
  if (input[0] === AST_REGIONS_FINGERPRINT) {
    holder.applySync(input, 1);
  }
}

/**
 * Drops values for each region chunk named by a `freeChunks` control.
 */
export function serveChunkFrees(freed: readonly number[], values: RegionValues): void {
  for (let at = 0; at < freed.length; at += AST_FREED_CHUNK_VALUES) {
    values.freeChunk(freed[at]!, freed[at + 1]!, freed[at + 2]!);
  }
}

/**
 * Serves the `disposeRegions` control in a worker: drops the holder's views
 * of the regions `ids` and the values that `values` keeps for them.
 */
export function serveRegionDisposal(
  ids: readonly number[],
  holder: ASTRegionHolder,
  values: RegionValues,
): void {
  for (const id of holder.applyDisposals(ids)) {
    values.release(id);
  }
}
