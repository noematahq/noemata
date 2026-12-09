import { astFormatFingerprint } from '@noemata/sql/ast/ast_format.ts';
import type { StatementASTDialect } from '@noemata/sql/ast/statement_ast_dialect.ts';
import { AST_SHAPES } from '../../artifacts/ast_tags.ts';
import {
  clickHouseEngineSettingsOf,
  type ClickHouseEngineSettings,
} from './engine/clickhouse_engine_settings.ts';
import { ClickHouseStatementReader } from './engine/clickhouse_statement_reader.ts';
import { printAST } from './print_ast.ts';

/**
 * A cache of the settings objects that this realm received by key from
 * another thread, so a worker has one object for each combination of
 * settings, as the calling thread has (`ClickHouseDialect.withQuerySettings`).
 *
 * - Owner: {@link CLICKHOUSE_STATEMENT_AST} of this realm.
 * - Key: `ClickHouseEngineSettings.key`.
 * - Bound: the distinct combinations of query settings of the deployment.
 * - Release: the realm ends; a worker's entries end with the worker.
 */
const RECEIVED_SETTINGS = new Map<string, ClickHouseEngineSettings>();

/**
 * What a thread that receives ClickHouse statement ASTs reads them with: the
 * printer, and the in-memory planner's reading under the query settings of
 * one statement.
 */
export const CLICKHOUSE_STATEMENT_AST: StatementASTDialect<ClickHouseEngineSettings> = {
  // Computed once per realm from the format and from the name, the form, the fields and the field types of every tag.
  fingerprint: astFormatFingerprint(AST_SHAPES),
  print: printAST,
  reader: (statement, settings) => new ClickHouseStatementReader(statement, settings),
  settingsKey: (settings) => settings.key,
  settings(key) {
    let settings = RECEIVED_SETTINGS.get(key);
    if (settings === undefined) {
      settings = clickHouseEngineSettingsOf(key);
      RECEIVED_SETTINGS.set(key, settings);
    }
    return settings;
  },
};
