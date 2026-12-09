import type { StatementReader } from '../engine/statement_reader.ts';
import type { SQLPlaceholder } from '../placeholders.ts';
import type { SQLDialect } from '../sql_dialect.ts';
import type { StatementAST } from './statement_ast.ts';

/** The SQL text of a statement AST in one dialect. */
export interface PrintedStatement {
  sql: string;
  /** The value of each parameter that `sql` names and the statement holds a value for, by name. */
  parameters: Record<string, unknown>;
  /** Each placeholder of `sql` in source order, when the printer found them all. */
  placeholders?: readonly SQLPlaceholder[];
}

/** Prints a statement AST as the SQL text of one dialect; `pretty` prints one clause per line. */
export type StatementPrinter = (
  statement: StatementAST,
  options: { pretty: boolean },
) => PrintedStatement;

/**
 * What a thread that receives statement ASTs holds of one dialect.
 * `Settings` is the dialect's object of the query settings that the
 * in-memory planner reads for one statement.
 */
export interface StatementASTDialect<Settings = unknown> {
  /**
   * The fingerprint of the format and of the dialect's tag table
   * (`astFormatFingerprint`). Two builds with equal fingerprints lay out
   * regions and fragments the same way and give every tag the same shape,
   * so one reads the fragments that the other wrote.
   */
  readonly fingerprint: number;
  readonly print: StatementPrinter;
  /** The in-memory planner's reading of `statement` under `settings`. */
  reader(statement: StatementAST, settings: Settings): StatementReader;
  /**
   * The text that carries `settings` to another thread. Two settings
   * objects have equal keys exactly when the planner reads every statement
   * the same way under both.
   */
  settingsKey(settings: Settings): string;
  /**
   * The settings object of `key` in this thread: one object for each key,
   * however often it is asked for.
   */
  settings(key: string): Settings;
}

/** The dialects that a renderer or a worker serves. */
export type StatementASTDialects = Readonly<Partial<Record<SQLDialect, StatementASTDialect>>>;
