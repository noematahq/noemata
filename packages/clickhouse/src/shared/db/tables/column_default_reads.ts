import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';

/** A declared column with the declared columns its default reads. */
export interface ColumnDefaultReads {
  name: string;
  /** The declared columns that the column's default reads. Empty for a column without a default. */
  defaultReads: readonly string[];
}

/**
 * The names a column default reads, or why they cannot be listed: `syntax`
 * for text that is not one expression, and `scope` for an expression that
 * reads a qualified name, a subquery, `*`, or a named window.
 */
export type DefaultExpressionReads =
  { names: ReadonlySet<string> } | { unread: 'syntax' | 'scope' };

/** Returns the unqualified names that the column default `sql` reads. */
export function defaultExpressionReads(sql: string): DefaultExpressionReads {
  let node: QueryExpressionNode;
  try {
    node = clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);
  } catch (error) {
    if (!QueryParseError.is(error)) {
      throw error;
    }
    return { unread: 'syntax' };
  }
  if (NodeRead.of(node).view().is('syntax')) {
    return { unread: 'syntax' };
  }
  const { context } = clickhouseDialect;
  const names = freeNames(levelReferences(node.parse(context), context));
  return names === undefined ? { unread: 'scope' } : { names };
}

/**
 * Returns the columns of `columns` that the default of the column `name`
 * reads, directly or through the defaults of the columns it reads. The
 * result holds `name` only when the defaults form a cycle through it.
 */
export function transitiveDefaultReads(
  columns: readonly ColumnDefaultReads[],
  name: string,
): ReadonlySet<string> {
  const reads = new Map(columns.map((column) => [column.name, column.defaultReads]));
  const reached = new Set<string>();
  const pending = [...(reads.get(name) ?? [])];
  for (let read = pending.pop(); read !== undefined; read = pending.pop()) {
    if (!reached.has(read)) {
      reached.add(read);
      pending.push(...(reads.get(read) ?? []));
    }
  }
  return reached;
}

/**
 * Returns the first cycle among the defaults of `columns`, in declaration
 * order: column names of which each reads the next and the last reads the
 * first. Returns `null` when no default reads its own column, directly or
 * through other defaults.
 */
export function defaultReadCycle(columns: readonly ColumnDefaultReads[]): string[] | null {
  const reads = new Map(columns.map((column) => [column.name, column.defaultReads]));
  const settled = new Set<string>();
  const path: string[] = [];
  const visit = (name: string): string[] | null => {
    const at = path.indexOf(name);
    if (at !== -1) {
      return path.slice(at);
    }
    if (settled.has(name)) {
      return null;
    }
    path.push(name);
    for (const read of reads.get(name) ?? []) {
      const cycle = visit(read);
      if (cycle !== null) {
        return cycle;
      }
    }
    path.pop();
    settled.add(name);
    return null;
  };
  for (const { name } of columns) {
    const cycle = visit(name);
    if (cycle !== null) {
      return cycle;
    }
  }
  return null;
}

const LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

/** Returns the reads of `cycle` ({@link defaultReadCycle}) as text: `"a" reads "b" and "b" reads "a"`. */
export function describeDefaultReadCycle(cycle: readonly string[]): string {
  return LIST.format(cycle.map((name, i) => `"${name}" reads "${cycle[(i + 1) % cycle.length]!}"`));
}

/**
 * Returns `columns` with each column after the columns of `columns` that its
 * default reads, and in the given order otherwise. The defaults of `columns`
 * form no cycle ({@link defaultReadCycle}).
 */
export function orderedByDefaultReads<Column extends ColumnDefaultReads>(
  columns: readonly Column[],
): Column[] {
  const byName = new Map(columns.map((column) => [column.name, column]));
  const visited = new Set<Column>();
  const ordered: Column[] = [];
  const place = (column: Column): void => {
    if (visited.has(column)) {
      return;
    }
    visited.add(column);
    for (const read of column.defaultReads) {
      const before = byName.get(read);
      if (before !== undefined) {
        place(before);
      }
    }
    ordered.push(column);
  };
  columns.forEach(place);
  return ordered;
}
