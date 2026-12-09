import type { StatementASTDialect } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { ArenaAcquisition } from '@noemata/table/arena_acquisition.ts';
import type { Table } from '@noemata/table/table.ts';
import type { WorkerEncodedInput } from '@noemata/workers/worker_pool_types.ts';
import type { InMemoryEngine, InMemoryEngineStatement } from './in_memory_engine.ts';
import type { InMemoryRunResult } from './in_memory_statement_program.ts';
import { appendSQLTaskResult, appendSQLTaskTables, decodeSQLTaskTable } from './sql_task_tables.ts';
import type { SQLWorkerArena } from './sql_worker_arena.ts';
import { SQLWireReader } from './sql_worker_codec.ts';
import {
  decodeStatementAnswer,
  type StatementTaskAnswer,
  type StatementTaskSends,
} from './statement_task.ts';

/*
 * An execute task and its result each use one array.
 *
 * Task: a statement task (`statement_task.ts`) with the key of the
 * statement's settings (`StatementASTDialect.settingsKey`) before the
 * statement, which travels with its parameter values, and the name and the
 * table of each input (`sql_worker_codec.ts`) after it.
 * Result: a table or a refusal as `sql_worker_codec.ts` encodes a task
 * result, which starts with a value that is not negative; or an answer
 * that every statement task shares (`statement_task.ts`).
 */

/** The index of the statement in an execute task. */
export const EXECUTE_TASK_STATEMENT = 3;

/** The index of the settings key in an execute task. */
export const EXECUTE_TASK_SETTINGS = 2;

/** A statement to plan and run over its tables. */
export interface StatementExecuteInput<Settings = unknown> {
  /** The dialect of the statement, as the worker entry names it. */
  readonly name: SQLDialect;
  /** The calling thread's entry of the dialect. */
  readonly dialect: StatementASTDialect<Settings>;
  readonly statement: InMemoryEngineStatement<Settings>;
  /** Every table of the execution. The task carries all of them, because the plan that names its inputs is made in the worker. */
  readonly tables: ReadonlyMap<string, Table>;
  /** The stack that releases input table arena blocks; `null` leaves them until eviction. */
  readonly lifetime: DisposableStack | null;
  /**
   * The arena publications of {@link tables}, in the order of their keys,
   * which the engine releases once the run's submission has settled; `null`
   * for a pool without an arena and for a run that started while the pool
   * ran its tasks on the calling thread. A task without an acquisition sends
   * every table in a packet.
   */
  readonly acquisition: ArenaAcquisition | null;
  /** The engine that runs the statement when the pool runs its tasks on the calling thread. */
  readonly inline: InMemoryEngine<Settings>;
}

/** An execute task in the layout above. */
export type StatementExecuteMessage = readonly unknown[];
/** An execute result in the layout above. */
export type StatementExecuteOutput = readonly unknown[];

/** Encodes the execution of `input.statement` for the pool of `sends`. */
export function encodeExecuteTask<Settings>(
  input: StatementExecuteInput<Settings>,
  sends: StatementTaskSends,
): WorkerEncodedInput<StatementExecuteMessage> {
  const { statement, tables, dialect } = input;
  const message: unknown[] = [
    input.name,
    dialect.fingerprint,
    dialect.settingsKey(statement.settings),
  ];
  const transferList: ArrayBuffer[] = [];
  sends.append(message, transferList, statement.ast, true);
  // The message's claim keeps the result block until the worker can no longer write into it.
  const release = appendSQLTaskResult(message, input.acquisition);
  appendSQLTaskTables(message, [...tables.keys()], tables, input.acquisition);
  return { value: message, transferList, release };
}

/**
 * The table or the refusal that `output` holds for the task of `input`.
 *
 * @throws the AST error that the worker raised (`decodeStatementAnswer`).
 */
export function decodeExecuted<Settings>(
  output: StatementExecuteOutput | StatementTaskAnswer,
  input: StatementExecuteInput<Settings>,
  arena: SQLWorkerArena | null,
): InMemoryRunResult {
  decodeStatementAnswer(output);
  const reader = new SQLWireReader(output);
  const refused = reader.refusal();
  if (refused !== null) {
    return { refused };
  }
  const { tables } = input;
  return decodeSQLTaskTable(
    reader,
    [...tables.keys()],
    tables,
    arena,
    input.acquisition,
    input.lifetime,
  );
}
