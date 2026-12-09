import type { QueryInterningTable } from '../query_interning_table.ts';
import type { SQLDialect } from '../sql_dialect.ts';
import type { InternedEntry } from './released_entries.ts';

/** The nodes and syntaxes of `table` that keep an AST fragment of `dialect`. */
export function entriesKeepingAST(
  table: QueryInterningTable,
  dialect: SQLDialect,
): InternedEntry[] {
  const keeping: InternedEntry[] = [];
  for (const node of table.nodes()) {
    if (node.keptAST(dialect) !== undefined) {
      keeping.push(node);
    }
  }
  for (const syntax of table.syntaxes()) {
    if (syntax.keptAST(dialect) !== undefined) {
      keeping.push(syntax);
    }
  }
  return keeping;
}

/**
 * Of `keeping`, the entries that kept a fragment before a release of `table`:
 * how many the release dropped, and how many of those still keep a fragment
 * or may keep one again. A correct release leaves `stillKeeping` at 0.
 */
export function releasedKeptAST(
  table: QueryInterningTable,
  dialect: SQLDialect,
  keeping: readonly InternedEntry[],
): { released: number; stillKeeping: number } {
  let released = 0;
  let stillKeeping = 0;
  for (const entry of keeping) {
    if (table.holds(entry)) {
      continue;
    }
    released++;
    if (entry.keptAST(dialect) !== undefined || entry.keepsAST) {
      stillKeeping++;
    }
  }
  return { released, stillKeeping };
}
