import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { tableFromIPC } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import { ClickHouseServerError } from '../clickhouse_errors.ts';
import type { ClickHouseRequest } from '../db/clickhouse_request.ts';
import type { ClickHouseExternalTable } from '../db/clickhouse_external_table.ts';
import type {
  ClickHouseConnection,
  ExternalTablesExecutor,
} from '../db/create_clickhouse_db_runtime.ts';
import { withArrowStreamSettings } from '../db/result_transport.ts';
import type { ChDBSessionHandle } from './chdb_session_registry.ts';
import { renderSettingsClause } from './chdb_client.ts';
import { buildParamSetPrefix } from './format_chdb_param.ts';
import { runChDBArrowQuery } from './run_chdb_arrow_query.ts';

/**
 * In-process equivalent of the multipart-HTTP external-tables transport.
 *
 * For each external table:
 *   1. Write the Arrow IPC bytes to a session-scoped tmp file.
 *   2. `CREATE TEMPORARY TABLE <name> ENGINE = Memory AS SELECT * FROM
 *      file('<path>', 'ArrowStream', '<structure>')` so the query body
 *      can reference the table by name unchanged.
 *
 * Run the user query with `FORMAT ArrowStream` via chDB's async binding,
 * which returns the same Arrow IPC bytes the HTTP path returns in memory
 * (no `INTO OUTFILE` round-trip); decode into a {@link Table}. Drop the
 * temporary tables on the way out so subsequent queries in the same
 * session don't collide on names.
 */
export function createChDBExternalTablesExecutor(
  handle: ChDBSessionHandle,
): ExternalTablesExecutor {
  return {
    async execute(
      request: ClickHouseRequest,
      externalTables: ClickHouseExternalTable[],
      connection: ClickHouseConnection,
    ): Promise<Table> {
      const sql = request.query ?? '';
      const parameters = request.query_params ?? {};
      const callId = randomUUID();

      const tableFiles: string[] = [];
      const setupStatements: string[] = [];
      const dropStatements: string[] = [];

      // Match the HTTP path's behavior of forwarding `connection.database`
      // so unqualified table references resolve in the same database under
      // both backends.
      const databasePrefix = connection.database
        ? `USE ${escapeSingleQuote(connection.database)};\n`
        : '';

      for (const table of externalTables) {
        const filePath = joinPath(handle.tmpDir, `ext_${callId}_${table.name}.arrow`);
        writeFileSync(filePath, table.data);
        tableFiles.push(filePath);
        setupStatements.push(
          `DROP TEMPORARY TABLE IF EXISTS ${table.name};\n` +
            `CREATE TEMPORARY TABLE ${table.name} ENGINE = Memory AS SELECT * FROM file('${escapeSingleQuote(filePath)}', 'ArrowStream', '${escapeSingleQuote(table.structure)}');\n`,
        );
        dropStatements.push(`DROP TEMPORARY TABLE IF EXISTS ${table.name};\n`);
      }

      const querySQL =
        databasePrefix +
        buildParamSetPrefix(parameters) +
        setupStatements.join('') +
        `${sql}\nFORMAT ArrowStream` +
        // The same settings the HTTP path puts on the URL, so both transports
        // ask for unframed Arrow rather than chDB's `lz4_frame` default.
        renderSettingsClause(withArrowStreamSettings(request.clickhouse_settings));

      let bytes: Buffer;
      try {
        bytes = await runChDBArrowQuery(handle, querySQL, request.signal);
      } finally {
        // Drop in a separate call so a query failure still releases the
        // temp tables for the next test using the same session.
        try {
          if (dropStatements.length > 0) {
            runChDB(handle, dropStatements.join(''));
          }
        } catch {
          /* best-effort */
        }
        for (const file of tableFiles) {
          try {
            unlinkSync(file);
          } catch {
            /* best-effort */
          }
        }
      }

      return Table.fromArrow(tableFromIPC(bytes, ARROW_READ_OPTIONS));
    },
  };
}

function runChDB(handle: ChDBSessionHandle, sql: string): void {
  try {
    handle.session.query(sql);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw ClickHouseServerError.parse(message) ?? new Error(message, { cause: error });
  }
}

/**
 * Escape a value for a ClickHouse single-quoted string literal.
 *
 * The backslash half is load-bearing, not defensive: ClickHouse applies
 * C-style unescaping inside string literals, so a lone `\` would be eaten
 * (or worse, `\b` read as a backspace). The structure string carries
 * back-quoted identifiers whose own escaping uses backslashes, and this
 * is the one transport that embeds it in SQL rather than posting it as a
 * form field — without this, a field name containing a backslash reaches
 * ClickHouse mangled and its column silently reads back as all-nulls.
 */
function escapeSingleQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "''");
}
