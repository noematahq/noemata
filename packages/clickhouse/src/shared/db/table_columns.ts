import type { DBQuery } from '@noemata/frames/shared/db/db_driver.ts';

interface ColumnRow {
  database: string;
  table: string;
  current: string;
  name: string;
}

/** Reads all column names, including ALIAS and MATERIALIZED columns, for the requested tables. */
export async function tableColumns(
  tables: readonly string[],
  query: DBQuery,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const parameters: Record<string, string> = {};
  const sources = tables.map((table, index) => {
    const dot = table.indexOf('.');
    const database = dot < 0 ? undefined : table.slice(0, dot);
    const name = dot < 0 ? table : table.slice(dot + 1);
    parameters[`table_${index}`] = name;
    if (database !== undefined) {
      parameters[`database_${index}`] = database;
    }
    return { table, database, name, index };
  });
  const scopes = sources.map(
    ({ database, index }) =>
      `(${database === undefined ? 'currentDatabase()' : `{database_${index}:String}`}, {table_${index}:String})`,
  );
  const rows = await query<ColumnRow>(
    {
      sql: `SELECT database, table, currentDatabase() AS current, name FROM system.columns WHERE default_kind != 'EPHEMERAL' AND (database, table) IN (${scopes.join(', ')}) ORDER BY database, table, position`,
      parameters,
    },
    { kind: 'schema', signal, timeout: { ms: 2000, onTimeout: 'reject' } },
  );
  return new Map(
    sources.map(({ table, database, name }) => [
      table,
      new Set(
        rows
          .filter((row) => row.database === (database ?? row.current) && row.table === name)
          .map((row) => row.name),
      ),
    ]),
  );
}
