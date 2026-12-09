/** SQL dialect identifier. */
export type SQLDialect = 'generic' | 'duckdb' | 'clickhouse' | 'doris';

/**
 * Quote a SQL identifier for the given dialect. Doubles the closing
 * delimiter when it appears inside the name (SQL-standard escaping).
 *
 * Backslashes are doubled because ClickHouse decodes C-style escapes inside
 * quoted identifiers. Without doubling, `a\b` becomes a backspace and names
 * a different column.
 */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/\\/g, '\\\\').replace(/"/g, '""')}"`;
}
