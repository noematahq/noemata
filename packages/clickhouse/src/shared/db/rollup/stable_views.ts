import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q } from '@noemata/sql/query_node.ts';

/** A catalog row returned by {@link rollupObjectsQuery}. */
export interface RollupObjectRow {
  database: string;
  name: string;
  /** The view's `SELECT` statement; empty for a table. */
  as_select: string;
  comment: string;
}

/**
 * Returns a catalog query for `<database>.<name>` objects and each view's
 * `SELECT` statement.
 */
export function rollupObjectsQuery(objects: readonly string[]): QueryObject {
  return clickhouseDialect.render(
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.ident('database')),
        q.uncached.selectItem(q.uncached.ident('name')),
        q.uncached.selectItem(q.uncached.ident('as_select')),
        q.uncached.selectItem(q.uncached.ident('comment')),
      ],
      from: q.uncached.ident(['system', 'tables']),
      where: q.uncached.in(
        q.uncached.call('concat', [
          q.uncached.ident('database'),
          q.uncached.string('.'),
          q.uncached.ident('name'),
        ]),
        {
          values: { expressions: [...new Set(objects)].map((object) => q.uncached.string(object)) },
        },
      ),
    }),
  );
}

/** Returns each single-table view's source table, keyed by view name. */
export function stableViewTargets(rows: readonly RollupObjectRow[]): Map<string, string> {
  const targets = new Map<string, string>();
  for (const row of rows) {
    if (row.as_select === '') {
      continue;
    }
    const statement = NodeRead.of(clickhouseDialect.parseOrRaw(q.uncached, row.as_select));
    const from = statement.is('select') ? statement.optional('from') : undefined;
    if (from !== undefined && from.is('identifier')) {
      const path = from.node.body;
      targets.set(row.name, typeof path === 'string' ? path : path[path.length - 1]!);
    }
  }
  return targets;
}

/** `table` without its database. */
export function leafName(table: string): string {
  const dot = table.includes('`') ? -1 : table.indexOf('.');
  return dot === -1 ? table : table.slice(dot + 1);
}
