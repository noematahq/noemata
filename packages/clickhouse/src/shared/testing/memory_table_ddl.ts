/**
 * Converts a `CREATE TABLE` statement that uses `MergeTree` to use `Memory`.
 * Keeps the column definitions and removes skip indexes and clauses after the
 * engine.
 */
export function memoryTableDDL(ddl: string): string {
  const engine = /\)\s*ENGINE\s*=\s*MergeTree\b(?:\(\))?[\s\S]*$/i;
  if (!engine.test(ddl)) {
    throw new Error(`Expected a CREATE TABLE statement with ENGINE = MergeTree: ${ddl}`);
  }
  return ddl
    .replace(/^\s*INDEX\s.*\n/gm, '')
    .replace(engine, ') ENGINE = Memory')
    .replace(/,(\s*\) ENGINE = Memory)$/, '$1');
}
