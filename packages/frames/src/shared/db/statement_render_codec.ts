import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type { PrintedStatement } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { SQLPlaceholder } from '@noemata/sql/placeholders.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { WorkerEncodedInput } from '@noemata/workers/worker_pool_types.ts';
import {
  decodeStatementAnswer,
  type StatementTaskAnswer,
  type StatementTaskSends,
} from './statement_task.ts';

/*
 * A render task and its result each use one array.
 *
 * Task: a statement task (`statement_task.ts`) with whether the text is
 * pretty before the statement, which travels without parameter values,
 * followed by the number of string and boolean values and each with its
 * position: the values that the printer can write into the text as literals
 * (`AST_PARAMETER_FIELDS.literal`).
 * Result: RENDERED, the SQL text, the number of parameters the text names,
 * each name with its position in the statement's parameter list, `-1`, or
 * the string or boolean value that the task carried at that position,
 * the number of placeholders or `-1` when the printer did not find them
 * all, and the name, type, start and end of each placeholder; or an answer
 * that every statement task shares (`statement_task.ts`).
 */
const RENDERED = 0;

/** The index of the statement in a render task. */
export const RENDER_TASK_STATEMENT = 3;

/** The index of the pretty flag in a render task. */
export const RENDER_TASK_PRETTY = 2;

/** A statement to render. */
export interface StatementRenderInput {
  readonly statement: StatementAST;
  readonly dialect: SQLDialect;
  readonly pretty: boolean;
}

/** A render task in the layout above. */
export type StatementRenderMessage = readonly unknown[];
/** A render result in the layout above. */
export type StatementRenderOutput = readonly unknown[];

/**
 * Encodes the render of `input.statement`; `fingerprint` is the calling
 * thread's fingerprint of the format and the dialect's tag table.
 */
export function encodeRenderTask(
  input: StatementRenderInput,
  fingerprint: number,
  sends: StatementTaskSends,
): WorkerEncodedInput<StatementRenderMessage> {
  const message: unknown[] = [input.dialect, fingerprint, input.pretty];
  const transferList: ArrayBuffer[] = [];
  sends.append(message, transferList, input.statement, false);
  const values = input.statement.parameters;
  const count = message.length;
  message.push(0);
  for (let position = 0; position < values.length; position++) {
    const value = values[position];
    if (typeof value === 'string' || typeof value === 'boolean') {
      message.push(position, value);
    }
  }
  message[count] = (message.length - count - 1) / 2;
  return { value: message, transferList, release: null };
}

/**
 * The parameter list of a statement received without values (`statement`,
 * whose values are their positions) with the string and boolean values that
 * the render task carries from `at` in place: the list a worker prints with.
 */
export function renderParameters(
  statement: StatementAST,
  message: StatementRenderMessage,
  at: number,
): unknown[] {
  const parameters = [...statement.parameters];
  const end = at + 1 + (message[at] as number) * 2;
  for (let index = at + 1; index < end; index += 2) {
    parameters[message[index] as number] = message[index + 1];
  }
  return parameters;
}

/**
 * Encodes the print of a statement whose parameter values are their
 * positions (`receiveStatementAST`).
 */
export function encodeRendered(printed: PrintedStatement): StatementRenderOutput {
  const out: unknown[] = [RENDERED, printed.sql, 0];
  let names = 0;
  for (const name in printed.parameters) {
    out.push(name, printed.parameters[name] ?? -1);
    names++;
  }
  out[2] = names;
  const placeholders = printed.placeholders;
  out.push(placeholders === undefined ? -1 : placeholders.length);
  for (const placeholder of placeholders ?? []) {
    out.push(placeholder.name, placeholder.type, placeholder.start, placeholder.end);
  }
  return out;
}

/**
 * The print that `output` holds, with the parameter values of
 * `input.statement`.
 *
 * @throws the AST error that the worker raised (`decodeStatementAnswer`).
 */
export function decodeRendered(
  output: StatementRenderOutput | StatementTaskAnswer,
  input: StatementRenderInput,
): PrintedStatement {
  decodeStatementAnswer(output);
  const values = input.statement.parameters;
  const parameters: Record<string, unknown> = {};
  let at = 3;
  for (const end = at + (output[2] as number) * 2; at < end; at += 2) {
    const entry = output[at + 1];
    parameters[output[at] as string] = typeof entry === 'number' ? values[entry] : entry;
  }
  const count = output[at++] as number;
  if (count === -1) {
    return { sql: output[1] as string, parameters };
  }
  const placeholders = new Array<SQLPlaceholder>(count);
  for (let index = 0; index < count; index++, at += 4) {
    placeholders[index] = {
      name: output[at] as string,
      type: output[at + 1] as string,
      start: output[at + 2] as number,
      end: output[at + 3] as number,
    };
  }
  return { sql: output[1] as string, parameters, placeholders };
}
