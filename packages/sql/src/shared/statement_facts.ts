import type { AnalysisContext } from './analysis_context.ts';
import type { FreePlaceholder, FreePlaceholderDialect } from './free_placeholders.ts';
import type { QueryNode } from './query_node.ts';
import { referencedTables } from './table_references.ts';

/**
 * The facts of a statement's query that a run reads before it plans: the
 * tables the query reads and the placeholders it leaves free. An invocation
 * allocates the record on the first read (`QueryInvocationNode.cachedTables`),
 * so every holder of an interned invocation reads one record.
 *
 * Each fact is a cache of one entry. The key of the tables is the analysis
 * context, and the key of the placeholders is the dialect; a process holds
 * one of each, and a read with another replaces the entry. The facts depend
 * on the query node alone, and the invocation that allocates the record owns
 * it.
 */
export class StatementFacts {
  #tables: { readonly context: AnalysisContext; readonly tables: ReadonlySet<string> } | undefined;
  #placeholders:
    | { readonly dialect: FreePlaceholderDialect; readonly list: readonly FreePlaceholder[] }
    | undefined;

  /** The tables that `query`, the owner of this record, reads in `context` (`referencedTables`). */
  tables(query: QueryNode, context: AnalysisContext): ReadonlySet<string> {
    const cached = this.#tables;
    if (cached !== undefined && cached.context === context) {
      return cached.tables;
    }
    const tables = referencedTables(query, context);
    this.#tables = { context, tables };
    return tables;
  }

  /** The placeholders that `query`, the owner of this record, leaves free under `dialect`. */
  freePlaceholders(query: QueryNode, dialect: FreePlaceholderDialect): readonly FreePlaceholder[] {
    const cached = this.#placeholders;
    if (cached !== undefined && cached.dialect === dialect) {
      return cached.list;
    }
    const list = query.freePlaceholders(dialect);
    this.#placeholders = { dialect, list };
    return list;
  }
}
